package org.openwebmap.app.ui

import org.openwebmap.app.core.api.outsideTransitCoverage
import org.openwebmap.app.core.model.TrafficSummary
import org.openwebmap.app.core.model.trafficSummary
import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalResources
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.Context
import android.text.format.DateFormat
import androidx.compose.foundation.Canvas
import androidx.compose.ui.semantics.clearAndSetSemantics
import kotlin.math.roundToInt
import org.openwebmap.app.map.Sketch
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.geo.cumulative
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import org.openwebmap.app.core.model.ElevationProfile
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.input.KeyboardType
import org.openwebmap.app.core.api.EV_USABLE
import org.openwebmap.app.core.api.chargingMinutes
import org.openwebmap.app.core.api.hasSteps
import org.openwebmap.app.core.model.BikeType
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.model.energyEstimate
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TrafficEventKind
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.text.AppStrings
import org.openwebmap.app.core.text.eventTitle
import org.openwebmap.app.core.text.formatDistance
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.data.Prefs
import java.util.Calendar
import java.util.Date
import java.util.Locale

/** The time of day as the device shows times (12 or 24 hours). */
internal fun clockTime(context: Context, at: Long): String = DateFormat.getTimeFormat(context).format(Date(at))

/**
 * "17:50 – 18:26", with the day in front when it is not today's ("Mon 05:57 – 08:42"): the
 * next connection from a village may be the day after tomorrow's.
 */
internal fun clockSpan(context: Context, start: Long, end: Long, now: Long = System.currentTimeMillis()): String {
    val span = "${clockTime(context, start)} – ${clockTime(context, end)}"
    val day = Calendar.getInstance().apply { timeInMillis = start }
    val today = Calendar.getInstance().apply { timeInMillis = now }
    val sameDay = day.get(Calendar.YEAR) == today.get(Calendar.YEAR) && day.get(Calendar.DAY_OF_YEAR) == today.get(Calendar.DAY_OF_YEAR)
    if (sameDay) return span
    val weekday = day.getDisplayName(Calendar.DAY_OF_WEEK, Calendar.SHORT, Locale.getDefault()).orEmpty()
    // further than a week away the weekday alone would be the wrong one's
    val far = kotlin.math.abs(start - now) > 6 * 24 * 3_600_000L
    return if (far) "${DateFormat.getMediumDateFormat(context).format(Date(start))} $span" else "$weekday $span"
}

@Composable
internal fun DirectionsPanel(vm: AppViewModel, ui: UiState, settings: Prefs, requestLocation: () -> Unit) {
    // a trip opened from a link shows (and is planned with) the link's options
    val prefs = ui.linkOptions?.let { settings.copy(routeOptions = it.copy(wheelchair = false), wheelchair = it.wheelchair) } ?: settings
    val strings = vm.strings
    val locale = Locale.forLanguageTag(strings.locale)
    // new routes are on their way while the ones of before still show (an option was changed)
    val reloading = keepsRoutesShown(ui.routeLoad, ui.routes.size, prefs.transit)
    Column(Modifier.verticalScroll(rememberScrollState()).testTag("directionsPanel")) {
        PanelHeader(stringResource(R.string.directions), onBack = { vm.back() })
        Row(Modifier.padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                EndpointField(stringResource(R.string.fromPoint), ui.from?.name ?: stringResource(R.string.myLocation), "fromField") { vm.openSearch(SearchTarget.FROM) }
                // a connection by train has no stops on the way: they wait for the other tabs
                if (!prefs.transit) {
                    ui.via.forEachIndexed { i, stop ->
                        StopField(
                            label = stringResource(R.string.stopNumber, (i + 1).toString()),
                            name = stop.name,
                            index = i,
                            last = i == ui.via.lastIndex,
                            onPick = { vm.pickStop(i) },
                            onMove = { by -> vm.moveStop(i, by) },
                            onRemove = { vm.removeStop(i) },
                        )
                    }
                }
                EndpointField(stringResource(R.string.to), ui.to?.name ?: "", "toField") { vm.openSearch(SearchTarget.TO) }
            }
            IconButton(onClick = vm::swap) { OwmIcon(R.drawable.ic_swap, stringResource(R.string.swap)) }
        }
        Row(Modifier.horizontalScroll(rememberScrollState())) {
            if (!prefs.transit && ui.to != null && ui.via.size < MAX_STOPS) {
                TextButton(onClick = { vm.pickStop() }, Modifier.padding(start = 8.dp).testTag("addStop")) {
                    OwmIcon(R.drawable.ic_plus, null, size = 18.dp)
                    Text(stringResource(R.string.addStop), Modifier.padding(start = 6.dp))
                }
            }
            // with two stops or more, the quickest order of them
            if (!prefs.transit && ui.to != null && ui.via.size >= 2) {
                TextButton(onClick = vm::optimizeStops, Modifier.padding(start = 8.dp).testTag("optimizeStops"), enabled = ui.optimizeLoad != Load.LOADING) {
                    OwmIcon(R.drawable.ic_directions, null, size = 18.dp)
                    Text(stringResource(if (ui.optimizeLoad == Load.LOADING) R.string.optimizing else R.string.optimizeStops), Modifier.padding(start = 6.dp))
                }
            }
        }
        if (ui.optimizeLoad == Load.ERROR) {
            Text(
                stringResource(R.string.optimizeFailed),
                Modifier.padding(horizontal = 16.dp).testTag("optimizeFailed"),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.error,
            )
        }
        ModeTabs(prefs, ui.modeTimes, vm.strings, onMode = vm::setMode, onTransit = vm::setTransit)
        if (prefs.transit) {
            TripTimeChips(
                ui.tripTime, ui.arriveBy, prefs.wheelchair, prefs.regionalOnly,
                onTime = vm::setTripTime, onWheelchair = vm::setWheelchair, onRegionalOnly = vm::setRegionalOnly,
            )
            if (prefs.regionalOnly) {
                Text(
                    stringResource(R.string.regionalOnlyNote),
                    Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            // shared bikes and scooters in the connections; none in a wheelchair (web: TransitOptions)
            if (prefs.wheelchair) {
                Text(
                    stringResource(R.string.transitWheelchairNote),
                    Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                FilterChip(
                    selected = prefs.routeOptions.sharing,
                    onClick = { vm.setOptions(prefs.routeOptions.copy(sharing = !prefs.routeOptions.sharing)) },
                    label = { Text(stringResource(R.string.useSharing)) },
                    leadingIcon = { OwmIcon(R.drawable.ic_bike, null, size = 18.dp) },
                    modifier = Modifier.padding(horizontal = 16.dp).testTag("sharing"),
                )
            }
        } else {
            // a car trip can be planned ahead too (the roadworks then, the usual traffic)
            if (prefs.mode == TravelMode.CAR) TripTimeChips(ui.tripTime, ui.arriveBy, wheelchair = null, regionalOnly = null, onTime = vm::setTripTime, onWheelchair = {}, onRegionalOnly = {})
            RouteOptionChips(vm, prefs)
            TripTools(vm, ui, prefs)
        }
        // its place is always there, so the panel keeps its height when the line comes and goes
        Box(Modifier.fillMaxWidth().padding(top = 4.dp).height(4.dp)) {
            if (reloading) LinearProgressIndicator(Modifier.fillMaxWidth().testTag("routesReloading"))
        }
        when {
            reloading -> RouteResults(vm, ui, prefs, strings, locale, enabled = false)
            ui.routeLoad == RouteLoad.READY && prefs.transit -> {
                // some trains of the Dutch feed may show: Belgium's own lines are missing
                if (outsideTransitCoverage(vm.tripPoints())) {
                    Text(
                        stringResource(R.string.transitPartlyBelgium),
                        Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("transitPartlyBelgium"),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                TransitResults(vm, ui)
            }
            ui.routeLoad == RouteLoad.READY -> RouteResults(vm, ui, prefs, strings, locale, enabled = true)
            ui.routeLoad == RouteLoad.IDLE -> Unit
            ui.routeLoad == RouteLoad.LOCATING -> StatusRow(stringResource(R.string.locating), loading = true)
            ui.routeLoad == RouteLoad.LOADING ->
                StatusRow(stringResource(if (prefs.transit) R.string.transitSearching else R.string.routing), loading = true)
            ui.routeLoad == RouteLoad.NO_ROUTE -> StatusRow(
                stringResource(
                    when {
                        // (web: transit/coverage.ts: no Belgian timetables yet)
                        prefs.transit && outsideTransitCoverage(vm.tripPoints()) -> R.string.transitNotInBelgium
                        prefs.transit -> R.string.transitNone
                        else -> R.string.noRoute
                    },
                ),
            )
            ui.routeLoad == RouteLoad.TOO_FAR -> StatusRow(stringResource(R.string.routeTooFar))
            ui.routeLoad == RouteLoad.OUTSIDE_REGION -> StatusRow(stringResource(R.string.outsideRegion))
            ui.routeLoad == RouteLoad.ERROR ->
                StatusRow(stringResource(if (prefs.transit) R.string.transitError else R.string.routeError), onRetry = { vm.loadRoutes() })
            else -> StatusRow(
                stringResource(R.string.routeNeedsLocation),
                onRetry = { if (vm.hasLocationPermission) vm.loadRoutes() else requestLocation() },
            )
        }
    }
}

/** What a vehicle and a kind of bike are called. */
internal val Vehicle.label: Int
    get() = when (this) {
        Vehicle.CAR -> R.string.vehicleCar
        Vehicle.MOTORCYCLE -> R.string.vehicleMotorcycle
        Vehicle.SCOOTER -> R.string.vehicleScooter
        Vehicle.TRUCK -> R.string.vehicleTruck
    }

internal val BikeType.label: Int
    get() = when (this) {
        BikeType.CITY -> R.string.bikeCity
        BikeType.ROAD -> R.string.bikeRoad
        BikeType.MOUNTAIN -> R.string.bikeMountain
        BikeType.EBIKE -> R.string.bikeEbike
    }

/** A number of the options being typed in: a truck's height or weight, an electric car's range. */
private enum class OptionField { HEIGHT, WEIGHT, EV_RANGE }

/**
 * The options of the tab (web: DirectionsPanel.tsx `RouteOptionsForm`): the vehicle and what
 * it avoids by car (a truck with its height and weight, fuel-saving for the others), the kind
 * of bike, a route for a wheelchair on foot; ferries for all.
 */
@Composable
private fun RouteOptionChips(vm: AppViewModel, prefs: Prefs) {
    val o = prefs.routeOptions
    var editing by remember { mutableStateOf<OptionField?>(null) }
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        when (prefs.mode) {
            TravelMode.CAR -> {
                ChoiceChip(stringResource(o.vehicle.label), o.vehicle != Vehicle.CAR, Vehicle.entries.map { it to stringResource(it.label) }, "vehicle") {
                    vm.setOptions(o.copy(vehicle = it))
                }
                if (o.vehicle == Vehicle.TRUCK) {
                    FilterChip(true, { editing = OptionField.HEIGHT }, { Text("${stringResource(R.string.truckHeight)}: ${number(o.truckHeightM)}") }, Modifier.testTag("truckHeight"))
                    FilterChip(true, { editing = OptionField.WEIGHT }, { Text("${stringResource(R.string.truckWeight)}: ${number(o.truckWeightT)}") }, Modifier.testTag("truckWeight"))
                }
                FilterChip(o.avoidTolls, { vm.setOptions(o.copy(avoidTolls = !o.avoidTolls)) }, { Text(stringResource(R.string.avoidTolls)) })
                FilterChip(o.avoidHighways, { vm.setOptions(o.copy(avoidHighways = !o.avoidHighways)) }, { Text(stringResource(R.string.avoidHighways)) })
                if (o.vehicle == Vehicle.CAR) {
                    FilterChip(
                        o.electric,
                        { editing = OptionField.EV_RANGE },
                        { Text(if (o.electric) "${stringResource(R.string.evRange)}: ${o.evRangeKm}" else "${stringResource(R.string.evRange)}: ${stringResource(R.string.evRangeNone)}") },
                        Modifier.testTag("evRange"),
                        leadingIcon = { OwmIcon(R.drawable.ic_charging, null, size = 16.dp) },
                    )
                }
                if (o.vehicle != Vehicle.TRUCK) {
                    FilterChip(
                        o.eco,
                        { vm.setOptions(o.copy(eco = !o.eco)) },
                        { Text(stringResource(R.string.ecoRoute)) },
                        Modifier.testTag("eco"),
                        leadingIcon = { OwmIcon(R.drawable.ic_eco, null, size = 16.dp) },
                    )
                }
            }
            TravelMode.BIKE -> ChoiceChip(stringResource(o.bikeType.label), o.bikeType != BikeType.CITY, BikeType.entries.map { it to stringResource(it.label) }, "bikeType") {
                vm.setOptions(o.copy(bikeType = it))
            }
            TravelMode.WALK -> FilterChip(
                prefs.wheelchair,
                { vm.setWheelchair(!prefs.wheelchair) },
                { Text(stringResource(R.string.wheelchairRoute)) },
                Modifier.testTag("wheelchair"),
                leadingIcon = { OwmIcon(R.drawable.ic_accessibility, null, size = 16.dp) },
            )
        }
        FilterChip(o.avoidFerries, { vm.setOptions(o.copy(avoidFerries = !o.avoidFerries)) }, { Text(stringResource(R.string.avoidFerries)) })
    }
    when (editing) {
        null -> Unit
        OptionField.EV_RANGE -> NumberDialog(
            title = stringResource(R.string.evRange),
            initial = if (o.electric) o.evRangeKm.toString() else "",
            placeholder = stringResource(R.string.evRangeNone),
            // empty or under 50 km: not electric (as the web app's field)
            parse = { t -> if (t.isBlank()) 0.0 else t.trim().toIntOrNull()?.takeIf { it >= 0 }?.toDouble() },
            onDismiss = { editing = null },
        ) { v -> vm.setOptions(o.copy(evRangeKm = if (v >= 50) v.toInt().coerceAtMost(1000) else 0)) }
        else -> {
            val height = editing == OptionField.HEIGHT
            NumberDialog(
                title = stringResource(if (height) R.string.truckHeight else R.string.truckWeight),
                initial = number(if (height) o.truckHeightM else o.truckWeightT),
                parse = { t -> t.replace(',', '.').toDoubleOrNull()?.takeIf { it > 0 && it.isFinite() } },
                onDismiss = { editing = null },
            ) { v -> vm.setOptions(if (height) o.copy(truckHeightM = v) else o.copy(truckWeightT = v)) }
        }
    }
}

/** "4" or "3.8": a dimension as typed. */
private fun number(v: Double): String = if (v == Math.floor(v)) v.toLong().toString() else v.toString()

/** A chip that opens a menu of choices (the vehicle, the kind of bike). */
@Composable
private fun <T> ChoiceChip(label: String, selected: Boolean, choices: List<Pair<T, String>>, tag: String, onChoice: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        FilterChip(
            selected,
            { open = true },
            { Text(label, maxLines = 1) },
            Modifier.testTag(tag),
            trailingIcon = { OwmIcon(R.drawable.ic_chevron_down, null, size = 16.dp) },
        )
        DropdownMenu(open, { open = false }) {
            for ((value, name) in choices) {
                DropdownMenuItem({ Text(name) }, {
                    open = false
                    onChoice(value)
                }, Modifier.testTag("$tag-$value"))
            }
        }
    }
}

/** A number typed in (a truck's height or weight, a range); `parse` says what is taken. */
@Composable
private fun NumberDialog(title: String, initial: String, parse: (String) -> Double?, onDismiss: () -> Unit, placeholder: String? = null, onValue: (Double) -> Unit) {
    var text by remember { mutableStateOf(initial) }
    val parsed = parse(text)
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            OutlinedTextField(
                text,
                { text = it },
                singleLine = true,
                isError = parsed == null,
                placeholder = placeholder?.let { { Text(it) } },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                modifier = Modifier.testTag("numberField"),
            )
        },
        confirmButton = {
            TextButton({
                parsed?.let(onValue)
                onDismiss()
            }, enabled = parsed != null, modifier = Modifier.testTag("numberOk")) { Text(stringResource(android.R.string.ok)) }
        },
        dismissButton = { TextButton(onDismiss) { Text(stringResource(android.R.string.cancel)) } },
    )
}

/** "≈ 6.1 l petrol · 14 kg CO₂" or "≈ 19 kWh" for the selected car route (web: EvStops.tsx `EnergyLine`). */
@Composable
private fun EnergyLine(route: Route, electric: Boolean, locale: Locale) {
    val e = energyEstimate(route.maneuvers, electric)
    if (e.amount <= 0) return
    Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("energyLine"), verticalAlignment = Alignment.CenterVertically) {
        OwmIcon(R.drawable.ic_eco, null, size = 16.dp)
        Text(
            if (electric) stringResource(R.string.energyKwh, Math.round(e.amount).toString())
            else stringResource(R.string.energyPetrol, String.format(locale, "%.1f", e.amount), Math.round(e.co2Kg ?: 0.0).toString()),
            Modifier.padding(start = 6.dp),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/** Fast chargers to stop at when the range doesn't cover the trip; one tap adds them (web: EvStops.tsx). */
@Composable
private fun EvStops(vm: AppViewModel, plan: EvPlan, stopsNow: Int, rangeKm: Int, strings: AppStrings, locale: Locale) {
    @Composable
    fun note(text: Int, error: Boolean = false) = Text(
        stringResource(text),
        Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("evNote"),
        style = MaterialTheme.typography.bodyMedium,
        color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
    )
    val stops = plan.stops
    when {
        !plan.needed -> note(R.string.evNoStop)
        plan.load == Load.LOADING -> StatusRow(stringResource(R.string.evPlanning), loading = true)
        plan.load == Load.ERROR -> note(R.string.evUnavailable, error = true)
        stops == null -> note(R.string.evNoCharger, error = true)
        stops.isEmpty() -> note(R.string.evCovered)
        else -> Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("evStops")) {
            val minutes = chargingMinutes(stops, plan.route.lengthM, rangeKm * 1000 * EV_USABLE)
            Row(verticalAlignment = Alignment.CenterVertically) {
                OwmIcon(R.drawable.ic_charging, null, size = 16.dp)
                Text(stringResource(R.string.evStopsN, stops.size.toString()), Modifier.padding(start = 6.dp), style = MaterialTheme.typography.titleSmall)
            }
            stops.forEachIndexed { i, s ->
                val name = s.location.name ?: s.location.operator ?: stringResource(R.string.charging)
                val what = listOf(
                    "${number(s.powerKw)} kW",
                    stringResource(R.string.evAfter, formatDistance(s.alongM, locale)),
                    stringResource(R.string.evChargeMin, minutes[i].toString()),
                ).joinToString(" · ")
                Text("${i + 1}. $name · $what", Modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodyMedium)
            }
            val total = minutes.sum()
            Text(
                stringResource(R.string.evTotal, formatDuration(total * 60.0, strings), formatDuration(plan.route.timeS + total * 60, strings)),
                Modifier.padding(top = 6.dp),
                style = MaterialTheme.typography.bodyMedium,
            )
            TextButton(onClick = vm::addEvStops, enabled = stopsNow + stops.size <= MAX_STOPS, modifier = Modifier.testTag("evAddStops")) {
                OwmIcon(R.drawable.ic_plus, null, size = 16.dp)
                Text(stringResource(R.string.evAddStops), Modifier.padding(start = 6.dp))
            }
            Text(stringResource(R.string.evNote), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** For a car trip planned ahead: no live traffic, but the roadworks scheduled for that time (web: `PlannedWorks`). */
@Composable
private fun PlannedWorks(vm: AppViewModel, route: Route, ui: UiState, prefs: Prefs, strings: AppStrings) {
    @Composable
    fun line(text: String, tag: String, color: androidx.compose.ui.graphics.Color = MaterialTheme.colorScheme.onSurfaceVariant) =
        Text(text, Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag(tag), style = MaterialTheme.typography.bodyMedium, color = color)
    val o = prefs.routeOptions
    line(stringResource(R.string.plannedTimeHint), "plannedHint")
    if (route.plannedIncomplete || ui.plannedFailed) line(stringResource(R.string.plannedIncomplete), "plannedIncomplete", MaterialTheme.colorScheme.error)
    if (ui.planned.any { it.kind == TrafficEventKind.CLOSURE } || o.avoidPlanned) {
        FilterChip(
            o.avoidPlanned,
            { vm.setOptions(o.copy(avoidPlanned = !o.avoidPlanned)) },
            { Text(stringResource(R.string.avoidPlanned)) },
            Modifier.padding(horizontal = 16.dp).testTag("avoidPlanned"),
        )
    }
    val avoided = route.plannedAvoided
    when {
        route.plannedImpossible -> line(stringResource(R.string.avoidPlannedImpossible), "plannedImpossible", MaterialTheme.colorScheme.error)
        avoided != null && avoided > 0 -> line(
            if (avoided == 1) stringResource(R.string.avoidPlannedOne) else stringResource(R.string.avoidPlannedN, avoided.toString()),
            "plannedAvoided",
            MaterialTheme.colorScheme.primary,
        )
    }
    // feeds list one site per direction or stretch: the same title and dates once in the list
    val shown = ui.planned.distinctBy { "${eventTitle(it, strings)}|${it.direction.orEmpty()}|${it.endsAt.orEmpty()}" }
    if (shown.isNotEmpty()) {
        Text(
            if (shown.size == 1) stringResource(R.string.plannedOneOnRoute) else stringResource(R.string.plannedOnRoute, shown.size.toString()),
            Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp).testTag("plannedOnRoute"),
            style = MaterialTheme.typography.titleSmall,
        )
        for (event in shown.take(20)) {
            Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                OwmIcon(R.drawable.ic_warning, null, size = 18.dp)
                Text(
                    listOfNotNull(eventTitle(event, strings), event.direction).joinToString(" · "),
                    Modifier.padding(start = 8.dp),
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }
    }
}

/**
 * Car, bike, walk and public transport. The chosen one has its name beside its icon; under
 * each, how long the trip takes that way ("–": no route; web: DirectionsPanel.tsx `modeTimes`).
 */
@Composable
private fun ModeTabs(prefs: Prefs, times: Map<String, Double?>, strings: AppStrings, onMode: (TravelMode) -> Unit, onTransit: () -> Unit) {
    val count = TravelMode.entries.size + 1
    fun timeOf(key: String): String? = if (key !in times) null else times[key]?.let { formatDuration(it, strings) } ?: "–"
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
        TravelMode.entries.forEachIndexed { i, mode ->
            val chosen = !prefs.transit && prefs.mode == mode
            // the car tab says what drives: "Truck" with truck routing on (as the web app's)
            val vehicle = prefs.routeOptions.vehicle
            val name = stringResource(if (mode == TravelMode.CAR && vehicle != Vehicle.CAR) vehicle.label else mode.label)
            val time = timeOf(mode.name)
            SegmentedButton(
                selected = chosen,
                onClick = { onMode(mode) },
                shape = SegmentedButtonDefaults.itemShape(i, count),
                icon = {},
                // the chosen one is wider: its name is written out
                modifier = Modifier.weight(if (chosen) 1.8f else 1f).testTag("mode-${mode.name}").semantics { contentDescription = listOfNotNull(name, time).joinToString(", ") },
            ) { ModeLabel(mode.icon, name, chosen, time) }
        }
        val name = stringResource(R.string.transit)
        val time = timeOf(TRANSIT_TAB)
        SegmentedButton(
            selected = prefs.transit,
            onClick = onTransit,
            shape = SegmentedButtonDefaults.itemShape(count - 1, count),
            icon = {},
            modifier = Modifier.weight(if (prefs.transit) 1.8f else 1f).testTag("mode-TRANSIT").semantics { contentDescription = listOfNotNull(name, time).joinToString(", ") },
        ) { ModeLabel(R.drawable.ic_train, stringResource(R.string.transitShort), prefs.transit, time) }
    }
}

@Composable
private fun ModeLabel(icon: Int, name: String, chosen: Boolean, time: String?) {
    // the tab's description already says the name and the time: read once, not twice
    Column(Modifier.clearAndSetSemantics {}, horizontalAlignment = Alignment.CenterHorizontally) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OwmIcon(icon, null, size = 18.dp)
            // four names don't fit a phone's width: the icons tell the others apart
            if (chosen) Text(name, Modifier.padding(start = 6.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (time != null) Text(time, style = MaterialTheme.typography.labelSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** Leave now, at a time, or arrive by one; step-free walks; local and regional transport only. */
@Composable
private fun TripTimeChips(
    time: Long?,
    arriveBy: Boolean,
    wheelchair: Boolean?,
    regionalOnly: Boolean?,
    onTime: (Long?, Boolean) -> Unit,
    onWheelchair: (Boolean) -> Unit,
    onRegionalOnly: (Boolean) -> Unit,
) {
    val context = LocalContext.current
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        FilterChip(time == null, { onTime(null, false) }, { Text(stringResource(R.string.leaveNow)) }, Modifier.testTag("timeNow"))
        FilterChip(
            selected = time != null && !arriveBy,
            onClick = { pickTime(context, time) { onTime(it, false) } },
            label = { Text(if (time != null && !arriveBy) stringResource(R.string.departAt, clockTime(context, time)) else stringResource(R.string.departLabel)) },
            modifier = Modifier.testTag("timeDepart"),
        )
        FilterChip(
            selected = time != null && arriveBy,
            onClick = { pickTime(context, time) { onTime(it, true) } },
            label = { Text(if (time != null && arriveBy) stringResource(R.string.arriveBy, clockTime(context, time)) else stringResource(R.string.arriveLabel)) },
            modifier = Modifier.testTag("timeArrive"),
        )
        if (time != null) {
            FilterChip(
                selected = false,
                onClick = { pickDate(context, time) { onTime(it, arriveBy) } },
                label = { Text(stringResource(R.string.tripDate, DateFormat.getMediumDateFormat(context).format(Date(time)))) },
            )
        }
        if (wheelchair != null) {
            FilterChip(
                selected = wheelchair,
                onClick = { onWheelchair(!wheelchair) },
                label = { Text(stringResource(R.string.stepFree)) },
                leadingIcon = { OwmIcon(R.drawable.ic_accessibility, null, size = 18.dp) },
            )
        }
        if (regionalOnly != null) {
            FilterChip(
                selected = regionalOnly,
                onClick = { onRegionalOnly(!regionalOnly) },
                label = { Text(stringResource(R.string.regionalOnly)) },
                leadingIcon = { OwmIcon(R.drawable.ic_train, null, size = 18.dp) },
                modifier = Modifier.testTag("regionalOnly"),
            )
        }
    }
}

/** The system's clock dialog; the day stays the one of `current` (today without one). */
private fun pickTime(context: Context, current: Long?, onPicked: (Long) -> Unit) {
    val at = Calendar.getInstance().apply { current?.let { timeInMillis = it } }
    TimePickerDialog(
        context,
        { _, hour, minute ->
            at.set(Calendar.HOUR_OF_DAY, hour)
            at.set(Calendar.MINUTE, minute)
            at.set(Calendar.SECOND, 0)
            at.set(Calendar.MILLISECOND, 0)
            onPicked(at.timeInMillis)
        },
        at.get(Calendar.HOUR_OF_DAY),
        at.get(Calendar.MINUTE),
        DateFormat.is24HourFormat(context),
    ).show()
}

private fun pickDate(context: Context, current: Long, onPicked: (Long) -> Unit) {
    val at = Calendar.getInstance().apply { timeInMillis = current }
    DatePickerDialog(
        context,
        { _, year, month, day ->
            at.set(year, month, day)
            onPicked(at.timeInMillis)
        },
        at.get(Calendar.YEAR),
        at.get(Calendar.MONTH),
        at.get(Calendar.DAY_OF_MONTH),
    ).apply {
        // timetables reach neither back nor far ahead
        datePicker.minDate = System.currentTimeMillis() - 24 * 3_600_000L
        datePicker.maxDate = System.currentTimeMillis() + 45L * 24 * 3_600_000L
    }.show()
}

@Composable
private fun RouteResults(vm: AppViewModel, ui: UiState, prefs: Prefs, strings: AppStrings, locale: Locale, enabled: Boolean) {
    // dimmed while they are being replaced: still there to read, not there to start
    val dim by animateFloatAsState(if (enabled) 1f else 0.5f, label = "routesDim")
    // (dimmed and lit up gently; more or fewer routes, the list grows or shrinks)
    if (ui.routes.any { it.baselineTimeS != null }) LaunchedEffect(ui.trafficCountries == null) { vm.loadTrafficCountries() }
    Column(Modifier.alpha(dim).animateContentSize()) {
        ui.routes.forEachIndexed { i, route ->
            RouteCard(route, i, selected = i == ui.selectedRoute, strings = strings, locale = locale, enabled = enabled, traffic = trafficSummary(route, ui.trafficCountries)) { vm.selectRoute(i) }
        }
        ui.route?.let { RouteZones(vm, it) }
        ui.route?.let { route -> route.elevation?.let { ElevationChart(vm, route, it, locale) } }
        ui.route?.let { RoadBreakdownChart(vm, it, locale) }
        ui.route?.let { route ->
            val o = prefs.routing
            if (route.mode == TravelMode.CAR && o.vehicle != Vehicle.TRUCK) EnergyLine(route, o.electric, locale)
            ui.ev?.takeIf { it.route === route }?.let { EvStops(vm, it, ui.via.size, o.evRangeKm, strings, locale) }
            if (route.mode == TravelMode.WALK && o.wheelchair && hasSteps(route)) {
                Text(
                    stringResource(R.string.wheelchairSteps),
                    Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("wheelchairSteps"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error,
                )
            }
            // Valhalla takes "avoid" as a strong preference, not a ban (web: DirectionsPanel.tsx)
            if (route.mode == TravelMode.CAR && o.avoidHighways && route.hasHighway) {
                Text(
                    stringResource(R.string.usesMotorwayAnyway),
                    Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("usesMotorwayAnyway"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        WeatherWarnings(ui.routeWarnings, strings.language)
        ui.route?.takeIf { it.departAt != null }?.let { PlannedWorks(vm, it, ui, prefs, strings) }
        if (ui.incidents.isNotEmpty()) {
            Text(
                if (ui.incidents.size == 1) stringResource(R.string.trafficIncidentOnRoute) else stringResource(R.string.trafficIncidentsOnRoute, ui.incidents.size),
                Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp),
                style = MaterialTheme.typography.titleSmall,
            )
            for (event in ui.incidents.take(5)) {
                Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    OwmIcon(R.drawable.ic_warning, null, size = 18.dp)
                    Text(eventTitle(event, strings), Modifier.padding(start = 8.dp), style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
        Row(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = { vm.startNavigation() }, Modifier.weight(1f).testTag("startButton"), enabled = enabled) {
                OwmIcon(R.drawable.ic_navigation, null, size = 18.dp)
                Text(
                    stringResource(if (prefs.simulate) R.string.startSimulated else R.string.start),
                    Modifier.padding(start = 8.dp),
                    maxLines = 1,
                )
            }
            OutlinedButton(onClick = vm::showSteps, enabled = enabled) { Text(stringResource(R.string.steps)) }
        }
        if (ui.route != null) RouteActions(vm, enabled)
        if (enabled && ui.route != null) AlongRoute(vm, ui, prefs.mode, locale)
    }
}

/** "Fuel / charging / food along the route"; each place can be added as a stop (web: AlongRoute.tsx). */
@Composable
private fun AlongRoute(vm: AppViewModel, ui: UiState, mode: TravelMode, locale: Locale) {
    val along = ui.along
    Column(Modifier.fillMaxWidth().padding(bottom = 12.dp).testTag("alongRoute")) {
        Text(stringResource(R.string.alongRoute), Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.titleSmall)
        Row(
            Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            for (category in alongCategories(mode)) {
                FilterChip(
                    selected = along?.category == category,
                    onClick = { vm.searchAlong(category) },
                    label = { Text(stringResource(category.label)) },
                    leadingIcon = { OwmIcon(category.icon, null, size = 16.dp) },
                    modifier = Modifier.testTag("along-${category.name}"),
                )
            }
        }
        when {
            along == null -> Unit
            along.load == Load.LOADING -> StatusRow(stringResource(R.string.searchingAlong), loading = true)
            along.load == Load.ERROR -> StatusRow(stringResource(R.string.searchError), onRetry = {
                vm.searchAlong(null)
                vm.searchAlong(along.category)
            })
            along.places.isEmpty() -> StatusRow(stringResource(R.string.nothingAlong))
            else -> for (found in along.places) {
                val full = ui.via.size >= MAX_STOPS
                Row(
                    Modifier.fillMaxWidth().clickable { vm.showPlace(found.place) }.padding(start = 16.dp, end = 4.dp, top = 6.dp, bottom = 6.dp)
                        .testTag("alongPlace"),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(found.place.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge)
                        val where = buildString {
                            append(stringResource(R.string.alongAt, formatDistance(found.alongM, locale)))
                            if (found.offRouteM > 150) append(" · ").append(stringResource(R.string.offRoute, formatDistance(found.offRouteM, locale)))
                        }
                        Text(where, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    IconButton(onClick = { vm.addAlongStop(found) }, enabled = !full, modifier = Modifier.testTag("alongAdd")) {
                        OwmIcon(R.drawable.ic_plus, stringResource(R.string.addAsStop) + ": " + found.place.name, size = 20.dp)
                    }
                }
            }
        }
    }
}

@Composable
private fun EndpointField(label: String, value: String, tag: String, onClick: () -> Unit) {
    Surface(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = label, onClick = onClick).testTag(tag),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
    ) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 6.dp)) {
            Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(value.ifEmpty { "–" }, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** A stop on the way: tap to choose another place; move it earlier or later, or take it out. */
@Composable
private fun StopField(label: String, name: String, index: Int, last: Boolean, onPick: () -> Unit, onMove: (Int) -> Unit, onRemove: () -> Unit) {
    Surface(
        Modifier.fillMaxWidth().testTag("stopField-$index"),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).clickable(role = Role.Button, onClickLabel = label, onClick = onPick).padding(horizontal = 12.dp, vertical = 6.dp)) {
                Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (index > 0) IconButton(onClick = { onMove(-1) }, Modifier.size(40.dp)) { OwmIcon(R.drawable.ic_arrow_up, stringResource(R.string.moveStopUp), size = 18.dp) }
            if (!last) IconButton(onClick = { onMove(1) }, Modifier.size(40.dp)) { OwmIcon(R.drawable.ic_arrow_down, stringResource(R.string.moveStopDown), size = 18.dp) }
            IconButton(onClick = onRemove, Modifier.size(40.dp).testTag("removeStop-$index")) { OwmIcon(R.drawable.ic_close, stringResource(R.string.removeStop), size = 18.dp) }
        }
    }
}

@Composable
private fun RouteCard(route: Route, index: Int, selected: Boolean, strings: AppStrings, locale: Locale, enabled: Boolean, traffic: TrafficSummary?, onClick: () -> Unit) {
    Surface(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag("route-$index")
            .semantics { this.selected = selected }
            .clickable(enabled = enabled, role = Role.RadioButton, onClick = onClick),
        shape = MaterialTheme.shapes.medium,
        color = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainer,
    ) {
        Column(Modifier.padding(12.dp)) {
            // whole pieces go onto a next line on a narrow phone (one row squeezed the distance
            // into a letter per line next to the arrival time)
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                Text(formatDuration(route.timeS, strings), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                // planned ahead: when it leaves and arrives; leaving now: when it arrives (web: `arriveAround`)
                val context = LocalContext.current
                val at = route.departAt
                Text(
                    if (at != null) clockSpan(context, at, at + (route.timeS * 1000).toLong())
                    else stringResource(R.string.arriveAround, clockTime(context, System.currentTimeMillis() + (route.timeS * 1000).toLong())),
                    Modifier.testTag("routeClock"),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(formatDistance(route.lengthM, locale), color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (index == 0) Text(stringResource(R.string.fastest), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            }
            val notes = buildList {
                if (route.via.isNotEmpty()) add("${stringResource(R.string.viaRoads)} ${route.via.joinToString(", ")}")
                if (route.hasToll) add(stringResource(R.string.routeHasToll))
                if (route.hasFerry) add(stringResource(R.string.routeHasFerry))
            }
            if (notes.isNotEmpty()) Text(notes.joinToString(" · "), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (route.timeRestricted) {
                Text(
                    stringResource(R.string.routeTimeRestricted),
                    Modifier.testTag("routeTimeRestricted"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error,
                )
            }
            if (route.onPhone && route.mode.motorised) {
                // the server gave no answer (or offline mode is on): no jams or closures in this one
                Text(
                    stringResource(R.string.routeOnPhone),
                    Modifier.testTag("routeOnPhone"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            // computed on the phone: nothing known of the traffic
            if (!route.onPhone) {
                when (traffic) {
                    is TrafficSummary.Delay -> Text(
                        stringResource(R.string.trafficDelay, traffic.minutes.toString()),
                        Modifier.testTag("trafficDelay"),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.error,
                    )
                    TrafficSummary.NoDelay -> Text(
                        stringResource(R.string.noTrafficDelay),
                        Modifier.testTag("noTrafficDelay"),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.primary,
                    )
                    TrafficSummary.PartlyUnknown -> Text(
                        stringResource(R.string.trafficPartlyUnknown),
                        Modifier.testTag("trafficPartlyUnknown"),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    null -> Unit
                }
            }
        }
    }
}

/**
 * The heights along a bike or walking route: one line over a light wash, and what there is to
 * climb. A finger on it shows the distance and height there, with a dot at that point on the
 * map, until it lifts (web: ElevationChart.tsx, its `pointerleave`).
 */
@Composable
private fun ElevationChart(vm: AppViewModel, route: Route, profile: ElevationProfile, locale: Locale) {
    val line = MaterialTheme.colorScheme.primary
    val crosshair = MaterialTheme.colorScheme.onSurfaceVariant
    val ring = MaterialTheme.colorScheme.surface
    val low = profile.heightsM.min()
    val high = profile.heightsM.max()
    val total = profile.distancesM.last()
    val summary = stringResource(R.string.climbAndDescent, profile.ascentM.toString(), profile.descentM.toString())
    val range = stringResource(R.string.elevationRange, Math.round(low).toString(), Math.round(high).toString())
    // the sample under the finger (the samples are evenly spaced: the nearest index directly)
    var hover by remember(profile) { mutableStateOf<Int?>(null) }
    fun hoverAt(x: Float, width: Int) {
        if (width <= 0 || total <= 0) return
        val d = x / width * total
        val step = (profile.distancesM.getOrNull(1) ?: 30.0) - profile.distancesM[0]
        hover = (d / (if (step > 0) step else 30.0)).roundToInt().coerceIn(0, profile.heightsM.lastIndex)
    }
    val cum = remember(route) { cumulative(route.shape) }
    DisposableEffect(hover, route) {
        hover?.let { i ->
            // the profile's distances scaled to the shape's own length
            val along = profile.distancesM[i] * ((cum.lastOrNull() ?: 0.0) / (total.takeIf { it > 0 } ?: 1.0))
            vm.setSketch("elevation", listOf(Sketch.Dot(pointAlong(route.shape, cum, along).point, "elevation")))
        }
        onDispose { vm.setSketch("elevation", emptyList()) }
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("elevationChart")) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OwmIcon(R.drawable.ic_mountain, null, size = 18.dp)
            Text(
                "${stringResource(R.string.elevationProfile)}: $summary",
                Modifier.padding(start = 8.dp),
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        // the picture says what the two lines of text say: one description for a screen reader
        Canvas(
            Modifier.fillMaxWidth().padding(top = 6.dp).height(64.dp).testTag("elevationPlot")
                .semantics { contentDescription = range }
                .pointerInput(profile) {
                    detectTapGestures(onPress = {
                        hoverAt(it.x, size.width)
                        // lifted, or the sheet scrolls: gone (a drag sideways shows it again
                        // from its start)
                        tryAwaitRelease()
                        hover = null
                    })
                }
                // sideways only: up and down still scroll the sheet
                .pointerInput(profile) {
                    detectHorizontalDragGestures(
                        onDragStart = { hoverAt(it.x, size.width) },
                        onDragEnd = { hover = null },
                        onDragCancel = { hover = null },
                    ) { change, _ ->
                        change.consume()
                        hoverAt(change.position.x, size.width)
                    }
                },
        ) {
            if (total <= 0) return@Canvas
            // at least 40 m of vertical range, so flat routes look flat, not dramatic
            val span = maxOf(40.0, high - low)
            val floor = low - span * 0.1
            val top = floor + span * 1.2
            fun x(d: Double) = (d / total * size.width).toFloat()
            fun y(h: Double) = (size.height - (h - floor) / (top - floor) * size.height).toFloat()
            val path = Path()
            profile.distancesM.forEachIndexed { i, d ->
                if (i == 0) path.moveTo(x(d), y(profile.heightsM[i])) else path.lineTo(x(d), y(profile.heightsM[i]))
            }
            val area = Path().apply {
                addPath(path)
                lineTo(size.width, size.height)
                lineTo(0f, size.height)
                close()
            }
            drawPath(area, line.copy(alpha = 0.15f))
            drawPath(path, line, style = Stroke(width = 2.dp.toPx()))
            hover?.let { i ->
                val hx = x(profile.distancesM[i])
                val hy = y(profile.heightsM[i])
                drawLine(crosshair, Offset(hx, 0f), Offset(hx, size.height), strokeWidth = 1.dp.toPx())
                drawCircle(ring, radius = 5.5.dp.toPx(), center = Offset(hx, hy))
                drawCircle(line, radius = 3.5.dp.toPx(), center = Offset(hx, hy))
            }
        }
        val i = hover
        Text(
            if (i != null) "${formatDistance(profile.distancesM[i], locale)} · ${Math.round(profile.heightsM[i])} m" else range,
            Modifier.testTag("elevationReadout"),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/**
 * Share the trip as a link (it opens in the web app, and in this one) and save the route as a
 * GPX file (web: RouteActions.tsx; its QR code and printout are the browser's: the phone shares).
 */
@Composable
private fun RouteActions(vm: AppViewModel, enabled: Boolean) {
    val context = LocalContext.current
    val resources = LocalResources.current
    val scope = rememberCoroutineScope()
    var failed by remember { mutableStateOf(false) }
    val gpx = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/gpx+xml")) { uri ->
        val text = vm.tripGpx()
        if (uri == null || text == null) return@rememberLauncherForActivityResult
        scope.launch {
            failed = !withContext(Dispatchers.IO) {
                runCatching { context.contentResolver.openOutputStream(uri, "wt")?.use { it.write(text.toByteArray()) } != null }.getOrDefault(false)
            }
        }
    }
    val link = vm.tripLink()
    Row(Modifier.padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        if (link != null) {
            TextButton(
                onClick = {
                    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link)
                    context.startActivity(Intent.createChooser(send, null))
                },
                enabled = enabled,
                modifier = Modifier.testTag("shareTrip"),
            ) {
                OwmIcon(R.drawable.ic_share, null, size = 16.dp)
                Text(stringResource(R.string.share), Modifier.padding(start = 6.dp))
            }
        }
        TextButton(
            onClick = { gpx.launch("openwebmap-route-${java.time.LocalDate.now()}.gpx") },
            enabled = enabled,
            modifier = Modifier.testTag("exportRouteGpx"),
        ) {
            OwmIcon(R.drawable.ic_download, null, size = 16.dp)
            Text(stringResource(R.string.exportRouteGpx), Modifier.padding(start = 6.dp))
        }
    }
    if (failed) Text(resources.getString(R.string.exportFailed), Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.error)
}
