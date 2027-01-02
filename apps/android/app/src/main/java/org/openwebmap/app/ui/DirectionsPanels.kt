package org.openwebmap.app.ui

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.Context
import android.content.Intent
import android.text.format.DateFormat
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalPointerSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.horizontalScroll
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.zoneAt
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.text.NumberFormat
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.openwebmap.app.R
import org.openwebmap.app.core.api.EnergySaving
import org.openwebmap.app.core.api.StopTime
import org.openwebmap.app.core.api.VehicleKind
import org.openwebmap.app.core.api.ASSUMED_C
import org.openwebmap.app.core.api.Battery
import org.openwebmap.app.core.api.battery
import org.openwebmap.app.core.api.climbM
import org.openwebmap.app.core.api.Span
import org.openwebmap.app.core.api.TripUse
import org.openwebmap.app.core.api.Use
import org.openwebmap.app.core.api.Charge
import org.openwebmap.app.core.api.ChargePlan
import org.openwebmap.app.core.api.PlannedTime
import org.openwebmap.app.core.api.chargePlan
import org.openwebmap.app.core.api.fastestRouteIndex
import org.openwebmap.app.core.api.shortestRouteIndex
import org.openwebmap.app.core.api.hasSteps
import org.openwebmap.app.core.api.outsideTransitCoverage
import org.openwebmap.app.core.api.partialTransitCoverage
import org.openwebmap.app.core.api.TransitGap
import org.openwebmap.app.core.api.PaidEnergy
import org.openwebmap.app.core.api.paid
import org.openwebmap.app.core.api.routeEnergy
import org.openwebmap.app.core.api.routeLimitM
import org.openwebmap.app.core.api.missedStops
import org.openwebmap.app.core.geo.countryName
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.model.BikeType
import org.openwebmap.app.core.model.CarFuel
import org.openwebmap.app.core.model.EV_RESERVE_PCT
import org.openwebmap.app.core.model.EV_START_PCT
import org.openwebmap.app.core.model.SAC_LEVELS
import org.openwebmap.app.core.model.WalkType
import org.openwebmap.app.core.model.ElevationProfile
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TRUCK_HEIGHT
import org.openwebmap.app.core.model.TRUCK_WEIGHT
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TrafficEventKind
import org.openwebmap.app.core.model.TrafficSummary
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.model.energyEstimate
import org.openwebmap.app.core.model.trafficSummary
import org.openwebmap.app.core.text.viaNames
import org.openwebmap.app.core.text.AppStrings
import org.openwebmap.app.core.text.eventCause
import org.openwebmap.app.core.text.eventTitle
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.core.text.formatFuelEstimate
import org.openwebmap.app.data.Prefs
import org.openwebmap.app.map.Sketch

@Composable
internal fun DirectionsPanel(
    vm: AppViewModel,
    ui: UiState,
    settings: Prefs,
    requestLocation: () -> Unit,
    position: TransitListPosition?,
) {
    if (ui.gpxPreview != null) {
        TrackPreview(vm, ui.gpxPreview)
        return
    }
    val prefs = tripPrefs(ui, settings)
    val strings = vm.strings
    val locale = Locale.forLanguageTag(strings.locale)
    // new routes are on their way while the ones of before still show (an option was changed)
    val reloading = keepsRoutesShown(ui.routeLoad, ui.routes.size, prefs.transit)
    var card by rememberSaveable { mutableStateOf<DirectionsCard?>(null) }
    // The options and trip tools can have number fields of their own.
    if (card == null) DismissSearchKeyboard()
    // an opened card shows: the phone's sheet rises to it (at half height it would open below the edge)
    val raiseSheet = LocalRaiseSheet.current
    fun toggle(which: DirectionsCard) {
        card = if (card == which) null else which
        if (card != null) raiseSheet()
    }
    val sharing = ui.transitSearch?.sharing
    val scroll = rememberPanelScroll(position, sharing?.from, listed = sharing != null)
    // While more trips may still come, the phone's sheet is as high as it can get:
    // it would rise with them under a short list, and the map with it.
    val high = if (sharing != null) scroll.panel.fillMaxHeight() else scroll.panel
    Column(high.verticalScroll(scroll.state).testTag("directionsPanel")) {
        val invalidTruck = !prefs.transit && prefs.mode == TravelMode.CAR && prefs.routeOptions.invalidTruck
        val canSwap = vm.canSwap()
        PanelHeader(stringResource(R.string.directions), onBack = { vm.back() }) {
            if (ui.to != null) {
                IconButton(
                    onClick = { vm.loadRoutes(keepShown = true, refreshLocation = true) },
                    enabled = ui.routeLoad != RouteLoad.LOCATING && ui.routeLoad != RouteLoad.LOADING,
                ) {
                    OwmIcon(R.drawable.ic_refresh, stringResource(R.string.refreshRoute))
                }
            }
            // with stops the list has handles where the swap button was: reversing the whole trip
            // (endpoints and the order of the stops) stays one tap, up here
            // (public transport hides the stops: the list's own swap button is back there)
            if (ui.via.isNotEmpty() && ui.to != null && !prefs.transit) {
                IconButton(onClick = vm::swap, enabled = canSwap, modifier = Modifier.testTag("reverseTrip")) {
                    OwmIcon(R.drawable.ic_swap, stringResource(R.string.reverseTrip))
                }
            }
        }
        val legs = if (prefs.transit) emptyList() else legLabels(ui, strings)
        WaypointList(vm, ui.from, ui.via, ui.to, prefs.transit, canSwap, legs)
        // (wraps when the two don't fit side by side: large text)
        FlowRow {
            if (!prefs.transit && ui.to != null && ui.via.size < MAX_STOPS) {
                TextButton(onClick = { vm.pickStop() }, Modifier.padding(start = 8.dp).testTag("addStop")) {
                    OwmIcon(R.drawable.ic_plus, null, size = 18.dp)
                    Text(stringResource(R.string.addStop), Modifier.padding(start = 6.dp))
                }
            }
            // A ride takes just the two endpoints. Never silently drop a stop or a planned tour.
            if (ui.to != null && ui.via.isEmpty() && ui.activeTrack == null && ui.outing == null) {
                RideButton(vm, ui.from, ui.to)
            }
            // with two stops or more, the quickest order of them (which knows nothing of the times to
            // be somewhere)
            if (!prefs.transit && ui.to != null && ui.via.size >= 2 && ui.via.none { it.visit?.isFixed == true }) {
                TextButton(onClick = vm::optimizeStops, Modifier.padding(start = 8.dp).testTag("optimizeStops"), enabled = !invalidTruck && ui.optimizeLoad != Load.LOADING) {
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
        if (!prefs.transit && ui.outing == null && ui.activeTrack == null) StopTimes(vm, ui, prefs)
        ModeTabs(prefs, ui, vm.strings, onMode = vm::setMode, onTransit = vm::setTransit)
        // when to go, the options and the trip tools: pill chips, each opening its card below; they
        // wrap instead of running off the edge of a narrow side panel or with long (German) labels
        // at the phone sheet's middle stop, all down to these chips shows, and the top of the
        // first route (there are others to choose): often more than half the screen, with stops more
        val essential = LocalSheetEssential.current
        val routeTopPx = with(LocalDensity.current) { 48.dp.roundToPx() }
        DisposableEffect(essential) { onDispose { essential(0) } }
        FlowRow(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp).onGloballyPositioned {
                essential(it.positionInParent().y.roundToInt() + it.size.height + routeTopPx)
            },
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // a car trip can be planned ahead too (the roadworks then, the usual traffic)
            // an Outing's time is its Approach's
            if (prefs.transit || prefs.mode == TravelMode.CAR || ui.outing != null) WhenChip(
                ui.tripTime, ui.arriveBy,
                now = vm::now,
                zoneOf = { arriveBy ->
                    // An Outing times the journey from home to the start of the walk or ride.
                    val point = when {
                        ui.outing == null -> (if (arriveBy) ui.to else ui.from)?.lngLat
                        arriveBy -> ui.route?.shape?.firstOrNull() ?: ui.from?.lngLat
                        else -> (ui.outing.from ?: ui.outingStart)?.lngLat
                    }
                    point?.let(::zoneAt) ?: ZoneId.systemDefault()
                },
                onTime = vm::setTripTime,
            )
            OptionsChip(count = activeOptions(prefs), open = card == DirectionsCard.OPTIONS) { toggle(DirectionsCard.OPTIONS) }
            if (prefs.transit) {
                val count = prefs.preferredModes.size
                DisclosureChip(
                    label = stringResource(R.string.transitModes),
                    open = card == DirectionsCard.MODES,
                    onClick = { toggle(DirectionsCard.MODES) },
                    modifier = Modifier.testTag("transitModes"),
                    count = count,
                    countLabel = if (count > 0) stringResource(R.string.optionsOn, count.toString()) else null,
                )
            }
            // GBFS is a snapshot for a trip now, between two points. A transit search can
            // still have a direct ride when it found no connections.
            val rentalTrip = if (prefs.transit) {
                ui.transit != null && ui.tripTime == null && !prefs.routeOptions.bikeOnBoard
            } else {
                prefs.mode == TravelMode.BIKE && ui.routeLoad == RouteLoad.READY && ui.via.isEmpty() && ui.activeTrack == null && ui.outing == null
            }
            if (rentalTrip && !prefs.wheelchair && !ui.offline && ui.routeServer != null) {
                AssistChip(
                    onClick = vm::showRentals,
                    label = { Text(stringResource(R.string.directRentals)) },
                    leadingIcon = { OwmIcon(R.drawable.ic_bike, null, size = 18.dp) },
                    shape = CircleShape,
                    modifier = Modifier.testTag("directRentals"),
                )
            }
            if (!prefs.transit) {
                DisclosureChip(
                    label = stringResource(R.string.tripTools),
                    open = card == DirectionsCard.TOOLS,
                    onClick = { toggle(DirectionsCard.TOOLS) },
                    modifier = Modifier.testTag("tripToolsToggle"),
                    icon = R.drawable.ic_route,
                )
            }
        }
        if (invalidTruck) StatusRow(stringResource(R.string.truckDimensionsInvalid))
        DirectionsCardBox(card == DirectionsCard.OPTIONS) { OptionsCard(vm, prefs) }
        DirectionsCardBox(card == DirectionsCard.MODES && prefs.transit) { TransitModes(vm, prefs.preferredModes) }
        DirectionsCardBox(card == DirectionsCard.TOOLS && !prefs.transit) { TripTools(vm, ui, prefs) }
        // its place is always there, so the panel keeps its height when the line comes and goes
        Box(Modifier.fillMaxWidth().padding(top = 4.dp).height(4.dp)) {
            if (reloading) LinearProgressIndicator(Modifier.fillMaxWidth().testTag("routesReloading"))
        }
        when {
            ui.routeLoad == RouteLoad.READY && prefs.transit -> {
                // some trains of the neighbours' feeds may show: the country's own lines are missing
                val uncovered = outsideTransitCoverage(vm.transitEndpoints())
                if (uncovered != null) {
                    Text(
                        stringResource(R.string.transitPartlyIn, countryName(uncovered, locale)),
                        Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("transitPartlyUncovered"),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    TransitIncomplete(vm.transitEndpoints(), locale)
                }
                ui.transitSearch?.plan?.noTimetable?.let { NoTimetableNote(R.string.noTimetableNear, it) }
                if (ui.transitSearch?.preferredModesMissing == true) {
                    val note = when {
                        sharing == null -> R.string.transitModesUnavailable
                        sharing.rentalsFirst -> R.string.transitModesFirst
                        else -> R.string.transitModesUnshared
                    }
                    Text(
                        stringResource(note),
                        Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
                TransitResults(vm, ui, scroll) {
                    PinRouteButton(vm.tripLink(forShortcut = true), ui.to, R.drawable.ic_train, Modifier.padding(start = 8.dp))
                }
            }
            // Keep the previous route's chart and requests in composition while it is dimmed.
            reloading || ui.routeLoad == RouteLoad.READY -> RouteResults(vm, ui, prefs, strings, locale, enabled = !reloading)
            ui.routeLoad == RouteLoad.IDLE -> Unit
            ui.routeLoad == RouteLoad.LOCATING -> StatusRow(stringResource(R.string.locating), loading = true)
            ui.routeLoad == RouteLoad.LOADING ->
                StatusRow(stringResource(if (prefs.transit) R.string.transitSearching else R.string.routing), loading = true)
            ui.routeLoad == RouteLoad.NO_ROUTE -> {
                val uncovered = if (prefs.transit) outsideTransitCoverage(vm.transitEndpoints()) else null
                StatusRow(
                    if (uncovered != null) stringResource(R.string.transitNotIn, countryName(uncovered, locale))
                    else stringResource(if (prefs.transit) R.string.transitNone else R.string.noRoute),
                )
                if (prefs.transit) {
                    ui.transitSearch?.plan?.noTimetable?.let { NoTimetableNote(R.string.noTimetableNear, it) }
                    if (uncovered == null) TransitIncomplete(vm.transitEndpoints(), locale)
                }
            }
            ui.routeLoad == RouteLoad.TOO_FAR ->
                StatusRow(stringResource(R.string.routeTooFar, displayDistance(ui.tooFarM ?: routeLimitM(prefs.mode, prefs.routeOptions), locale)))
            ui.routeLoad == RouteLoad.OUTSIDE_REGION ->
                StatusRow(
                    ui.outsideCountry?.let { stringResource(R.string.outsideRegion, countryName(it, locale)) }
                        ?: stringResource(R.string.outsideRoutingArea),
                )
            ui.routeLoad == RouteLoad.ERROR ->
                StatusRow(ui.failed(if (prefs.transit) R.string.transitError else R.string.routeError), onRetry = { vm.loadRoutes() })
            ui.routeLoad == RouteLoad.BUSY ->
                StatusRow(stringResource(R.string.transitBusy), onRetry = { vm.loadRoutes() })
            else -> StatusRow(
                stringResource(R.string.routeNeedsLocation),
                onRetry = { if (vm.hasLocationPermission) vm.loadRoutes() else requestLocation() },
            )
        }
        Gap(12.dp)
    }
}

/** The cards the chips under the mode tabs open (one at a time). */
private enum class DirectionsCard { OPTIONS, TOOLS, MODES }

/** A card under the chips: it unfolds and folds. */
@Composable
private fun DirectionsCardBox(visible: Boolean, content: @Composable () -> Unit) {
    // once open, scrolled into view (below the fold of a side panel, or of a long sheet)
    val bring = remember { BringIntoViewRequester() }
    LaunchedEffect(visible) {
        if (visible) {
            delay(260)
            bring.bringIntoView()
        }
    }
    AnimatedVisibility(
        visible = visible,
        enter = fadeIn(tween(150)) + expandVertically(tween(220)),
        exit = fadeOut(tween(120)) + shrinkVertically(tween(200)),
    ) {
        Surface(
            Modifier.fillMaxWidth().bringIntoViewRequester(bring).padding(start = 16.dp, end = 16.dp, top = 8.dp),
            shape = MaterialTheme.shapes.large,
            color = MaterialTheme.colorScheme.surfaceContainer,
        ) { Box(Modifier.padding(vertical = 4.dp)) { content() } }
    }
}

/** How many of the options of this tab are not as they come (the count on the Options chip). */
private fun activeOptions(prefs: Prefs): Int {
    val o = prefs.routeOptions
    if (prefs.transit) {
        // sharing only counts while its chip shows (not with a wheelchair or a bike along)
        return listOf(
            prefs.wheelchair, prefs.regionalOnly, prefs.fewerTransfers, prefs.chances, o.bikeOnBoard,
            o.sharing && !prefs.wheelchair && !o.bikeOnBoard, o.parkRide && !prefs.wheelchair,
        ).count { it }
    }
    return when (prefs.mode) {
        TravelMode.CAR -> listOf(
            o.vehicle != Vehicle.CAR, o.avoidTolls, o.avoidHighways,
            o.vehicle == Vehicle.CAR && (o.electric || prefs.carFuel != CarFuel.PETROL),
            o.vehicle.supportsEco && o.eco,
        )
        TravelMode.BIKE -> listOf(o.bikeType != BikeType.CITY)
        TravelMode.WALK -> listOf(prefs.wheelchair, !prefs.wheelchair && o.walkType == WalkType.HIKE)
    }.count { it } + listOf(o.avoidFerries, prefs.routing.routeSpeed(prefs.mode) != null).count { it }
}

/**
 * A chip that opens a card or a menu below it: its label, how many of its settings are on (a
 * badge), and a chevron that turns when it is open. The same look as the web app's pill chips.
 */
@Composable
internal fun DisclosureChip(
    label: String,
    open: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    count: Int = 0,
    countLabel: String? = null,
    @DrawableRes icon: Int? = null,
    /** A chevron at its end: for a chip that opens a menu (one that opens a card shows it by its colour). */
    chevron: Boolean = false,
    wrapLabel: Boolean = false,
) {
    val turn by animateFloatAsState(if (open) 180f else 0f, label = "chevron")
    // a button that opens something (not a filter that is on or off: a screen reader says
    // "expanded", not "selected"); open in the green of every selection
    val scheme = MaterialTheme.colorScheme
    AssistChip(
        onClick = onClick,
        label = {
            Text(label, maxLines = if (wrapLabel) Int.MAX_VALUE else 1)
            if (count > 0) {
                Surface(
                    Modifier.padding(start = 6.dp).clearAndSetSemantics {},
                    shape = CircleShape,
                    color = scheme.primary,
                    contentColor = scheme.onPrimary,
                ) {
                    Text(
                        count.toString(),
                        Modifier.padding(horizontal = 6.dp),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        },
        leadingIcon = icon?.let { { OwmIcon(it, null, size = 18.dp) } },
        trailingIcon = if (chevron) {
            { OwmIcon(R.drawable.ic_chevron_down, null, Modifier.rotate(turn), size = 18.dp) }
        } else {
            null
        },
        // Give long words room between the icons at large text sizes.
        horizontalArrangement = if (wrapLabel) Arrangement.spacedBy(4.dp) else AssistChipDefaults.horizontalArrangement(),
        colors = if (open) {
            AssistChipDefaults.assistChipColors(
                containerColor = scheme.secondaryContainer,
                labelColor = scheme.onSecondaryContainer,
                leadingIconContentColor = scheme.onSecondaryContainer,
                trailingIconContentColor = scheme.onSecondaryContainer,
            )
        } else {
            AssistChipDefaults.assistChipColors(leadingIconContentColor = scheme.primary)
        },
        border = if (open) null else AssistChipDefaults.assistChipBorder(enabled = true),
        modifier = modifier.semantics {
            if (countLabel != null) stateDescription = countLabel
            if (open) collapse { onClick(); true } else expand { onClick(); true }
        },
    )
}

@Composable
private fun OptionsChip(count: Int, open: Boolean, onClick: () -> Unit) {
    DisclosureChip(
        label = stringResource(R.string.options),
        open = open,
        onClick = onClick,
        modifier = Modifier.testTag("optionsChip"),
        count = count,
        countLabel = if (count > 0) stringResource(R.string.optionsOn, count.toString()) else null,
        icon = R.drawable.ic_tune,
    )
}

private val transitModes = listOf(
    VehicleKind.SUBWAY to R.string.ptSubway,
    VehicleKind.TRAM to R.string.ptTram,
    VehicleKind.TRAIN to R.string.ptRail,
    VehicleKind.BUS to R.string.ptBus,
)

@Composable
private fun TransitModes(vm: AppViewModel, preferred: Set<VehicleKind>) {
    Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
        Text(stringResource(R.string.transitModesNote), style = MaterialTheme.typography.bodyMedium)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for ((mode, label) in transitModes) {
                FilterChip(
                    selected = mode in preferred,
                    onClick = { vm.togglePreferredMode(mode) },
                    label = { Text(stringResource(label)) },
                    leadingIcon = { OwmIcon(mode.icon, null, size = 18.dp) },
                    modifier = Modifier.testTag("prefer-${mode.name}"),
                )
            }
        }
    }
}

/** Public transport: step-free, local and regional trains only, shared bikes and scooters (web: TransitOptions). */
@Composable
private fun TransitOptions(vm: AppViewModel, prefs: Prefs) {
    Column {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(
                selected = prefs.wheelchair,
                onClick = { vm.setWheelchair(!prefs.wheelchair) },
                label = { Text(stringResource(R.string.preferStepFreeWalks)) },
                leadingIcon = { OwmIcon(R.drawable.ic_accessibility, null, size = 18.dp) },
                modifier = Modifier.testTag("stepFree"),
            )
            FilterChip(
                selected = prefs.regionalOnly,
                onClick = { vm.setRegionalOnly(!prefs.regionalOnly) },
                label = { Text(stringResource(R.string.regionalOnly)) },
                leadingIcon = { OwmIcon(R.drawable.ic_train, null, size = 18.dp) },
                modifier = Modifier.testTag("regionalOnly"),
            )
        }
        FilterChip(
            selected = prefs.fewerTransfers,
            onClick = { vm.setFewerTransfers(!prefs.fewerTransfers) },
            label = { Text(stringResource(R.string.fewerTransfers)) },
            leadingIcon = { OwmIcon(R.drawable.ic_swap, null, size = 18.dp) },
            modifier = Modifier.testTag("fewerTransfers"),
        )
        // one's own bike along (web: TransitOptions)
        FilterChip(
            selected = prefs.routeOptions.bikeOnBoard,
            onClick = { vm.setOptions { copy(bikeOnBoard = !prefs.routeOptions.bikeOnBoard) } },
            label = { Text(stringResource(R.string.transitBike)) },
            leadingIcon = { OwmIcon(R.drawable.ic_bike, null, size = 18.dp) },
            modifier = Modifier.testTag("bikeOnBoard"),
        )
        // park and ride: a drive to a P+R car park first; not in a wheelchair (web: TransitOptions)
        if (!prefs.wheelchair) {
            FilterChip(
                selected = prefs.routeOptions.parkRide,
                onClick = { vm.setOptions { copy(parkRide = !prefs.routeOptions.parkRide) } },
                label = { Text(stringResource(R.string.transitParkRide)) },
                leadingIcon = { OwmIcon(R.drawable.ic_car, null, size = 18.dp) },
                modifier = Modifier.testTag("parkRide"),
            )
        }
        // shared bikes and scooters in the connections; none in a wheelchair or with a bike of one's own
        if (!prefs.wheelchair && !prefs.routeOptions.bikeOnBoard) {
            FilterChip(
                selected = prefs.routeOptions.sharing,
                onClick = { vm.setOptions { copy(sharing = !prefs.routeOptions.sharing) } },
                label = { Text(stringResource(R.string.useSharing)) },
                leadingIcon = { OwmIcon(R.drawable.ic_bike, null, size = 18.dp) },
                modifier = Modifier.testTag("sharing"),
            )
        }
        FilterChip(
            selected = prefs.chances,
            onClick = { vm.setChances(!prefs.chances) },
            label = { Text(stringResource(R.string.transitChances)) },
            leadingIcon = { OwmIcon(R.drawable.ic_clock, null, size = 18.dp) },
            modifier = Modifier.testTag("chances"),
        )
        val notes = listOfNotNull(
            stringResource(R.string.transitChancesNote).takeIf { prefs.chances },
            stringResource(R.string.regionalOnlyNote).takeIf { prefs.regionalOnly },
            stringResource(R.string.preferStepFreeWalksNote).takeIf { prefs.wheelchair },
            stringResource(R.string.transitBikeNote).takeIf { prefs.routeOptions.bikeOnBoard },
            stringResource(R.string.transitParkRideNote).takeIf { prefs.routeOptions.parkRide && !prefs.wheelchair },
        )
        for (note in notes) {
            Text(note, Modifier.padding(horizontal = 4.dp, vertical = 4.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/**
 * When to go (public transport, or a car trip planned ahead): one chip ("Leave now", "Depart 17:30", "Arrive by 9:00")
 * with a menu, and the day beside it so either can be chosen first.
 */
@Composable
private fun WhenChip(time: Long?, arriveBy: Boolean, now: () -> Long, zoneOf: (Boolean) -> ZoneId, onTime: (Long?, Boolean) -> Unit) {
    val context = LocalContext.current
    val zone = zoneOf(arriveBy)
    var menu by remember { mutableStateOf(false) }
    fun chooseTime(arrival: Boolean) {
        menu = false
        val target = zoneOf(arrival)
        // The dialog edits only the clock. Keep the day shown on the date chip even
        // when the same instant falls on another day at the other end of the trip.
        val initial = time?.let {
            Instant.ofEpochMilli(it).atZone(zone).withZoneSameLocal(target).toInstant().toEpochMilli()
        }
        pickTime(context, initial, target) { onTime(it, arrival) }
    }
    Box {
        DisclosureChip(
            label = when {
                time == null -> stringResource(R.string.leaveNow)
                arriveBy -> stringResource(R.string.arriveBy, localClock(context, time, zone))
                else -> stringResource(R.string.departAt, localClock(context, time, zone))
            },
            open = menu,
            onClick = { menu = !menu },
            modifier = Modifier.testTag("whenChip"),
            icon = R.drawable.ic_clock,
            chevron = true,
        )
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            WhenItem(stringResource(R.string.leaveNow), time == null, "timeNow") {
                menu = false
                onTime(null, false)
            }
            WhenItem(stringResource(R.string.departLabel), time != null && !arriveBy, "timeDepart") {
                chooseTime(arrival = false)
            }
            WhenItem(stringResource(R.string.arriveLabel), time != null && arriveBy, "timeArrive") {
                chooseTime(arrival = true)
            }
        }
    }
    val day = if (time == null) {
        stringResource(R.string.timelineToday)
    } else {
        val locale = LocalLocale.current.platformLocale
        val pattern = DateFormat.getBestDateTimePattern(locale, "EEEMMMd")
        Instant.ofEpochMilli(time).atZone(zone).format(DateTimeFormatter.ofPattern(pattern, locale))
    }
    val dateLabel = stringResource(R.string.tripDate, if (time == null) day else mediumDate(context, time, zone))
    AssistChip(
        onClick = {
            // Read the current minute at the tap. Confirming today keeps "Leave now" and live traffic.
            val current = time ?: now() / 60_000 * 60_000
            pickDate(context, current, zone) { if (it != current) onTime(it, arriveBy) }
        },
        label = { Text(day) },
        leadingIcon = { OwmIcon(R.drawable.ic_calendar, null, size = 18.dp) },
        shape = CircleShape,
        modifier = Modifier.testTag("tripDate").semantics { contentDescription = dateLabel },
    )
}

@Composable
private fun WhenItem(text: String, chosen: Boolean, tag: String, onClick: () -> Unit) {
    DropdownMenuItem(
        text = { Text(text) },
        onClick = onClick,
        modifier = Modifier.testTag(tag).semantics { selected = chosen },
        trailingIcon = if (chosen) ({ OwmIcon(R.drawable.ic_check, null, size = 18.dp, tint = MaterialTheme.colorScheme.primary) }) else null,
    )
}

/** What a vehicle and a kind of bike are called. */
internal val Vehicle.label: Int
    get() = when (this) {
        Vehicle.CAR -> R.string.vehicleCar
        Vehicle.MOTORCYCLE -> R.string.vehicleMotorcycle
        Vehicle.SCOOTER -> R.string.vehicleScooter
        Vehicle.TRUCK -> R.string.vehicleTruck
    }

/**
 * The router took the nearest way the trip may use, which can be far from a stop: a hike
 * limited to T1 that "arrives" 2 km below the Zugspitzplatt, a drive to a hut in the woods (web:
 * DirectionsPanel.tsx `MissedStop`). Say so, and that the time is without the rest (dotted on
 * the map); on a hike below the highest grade, its limit may be why.
 */
@Composable
private fun MissedStopLine(route: Route, ui: UiState, options: RouteOptions, locale: Locale) {
    val hike = route.mode == TravelMode.WALK && !options.wheelchair && options.walkType == WalkType.HIKE &&
        options.hikeDifficulty < SAC_LEVELS.last
    val stops = ui.stopsToReach(stringResource(R.string.roundTripPoint))
    val missed = missedStops(route, stops).firstOrNull() ?: return
    val distance = displayDistance(missed.meters, locale)
    val text = when (missed.index) {
        0 -> stringResource(R.string.routeStartsFar, distance)
        stops.lastIndex -> stringResource(R.string.routeEndsShort, distance)
        else -> stringResource(R.string.routeMissesStop, distance, missed.index)
    }
    Text(
        listOfNotNull(
            text,
            stringResource(R.string.routeGapNotInTime),
            if (hike) stringResource(R.string.routeShortHike) else null,
        ).joinToString(" "),
        Modifier.padding(top = 4.dp).testTag("routeEndsShort"),
        style = MaterialTheme.typography.bodySmall,
        // a car park some way from the door is nothing unusual, a walk that doesn't get there is
        color = if (route.mode.motorised) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.error,
    )
}

internal val WalkType.label: Int
    get() = when (this) {
        WalkType.WALK -> R.string.walkTypeWalk
        WalkType.HIKE -> R.string.walkTypeHike
    }

internal val BikeType.label: Int
    get() = when (this) {
        BikeType.CITY -> R.string.bikeCity
        BikeType.ROAD -> R.string.bikeRoad
        BikeType.MOUNTAIN -> R.string.bikeMountain
        BikeType.EBIKE -> R.string.bikeEbike
    }

internal val CarFuel.label: Int
    get() = when (this) {
        CarFuel.PETROL -> R.string.enginePetrol
        CarFuel.DIESEL -> R.string.engineDiesel
        CarFuel.HYBRID -> R.string.engineHybrid
    }

/** A number of the options being typed in: a truck's height or weight, an electric car's range. */
private enum class OptionField { HEIGHT, WEIGHT, EV_RANGE, SPEED }

/**
 * The options of the tab (web: DirectionsPanel.tsx `RouteOptionsForm`): the vehicle and what
 * it avoids by car (truck height and weight, fuel-saving for cars and motorcycles), the kind
 * of bike, a route for a wheelchair on foot and ferries for all.
 */
@Composable
private fun OptionsCard(vm: AppViewModel, prefs: Prefs) {
    val o = prefs.routeOptions
    val units = prefs.distanceUnits
    val rangeLabel = stringResource(R.string.evRange, units.symbol)
    val rangeValue = (o.evRangeKm / units.kmPerUnit).roundToInt()
    val rangeLimits = (50 / units.kmPerUnit).roundToInt()..(1000 / units.kmPerUnit).roundToInt()
    var editing by remember { mutableStateOf<OptionField?>(null) }
    val mode = prefs.mode
    val range = prefs.routing.speedRange(mode)
    val speed = prefs.routing.routeSpeed(mode)
    val speedLabel = stringResource(when (mode) {
        TravelMode.CAR -> R.string.motorwaySpeed
        TravelMode.BIKE -> R.string.cyclingSpeed
        TravelMode.WALK -> R.string.walkingSpeed
    })
    // all of them in view, wrapped over lines (in one scrolling row the last ones were never seen)
    FlowRow(
        Modifier.padding(horizontal = 12.dp, vertical = 8.dp).testTag("optionsCard"),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (prefs.transit) TransitOptions(vm, prefs) else when (prefs.mode) {
            TravelMode.CAR -> {
                VehicleChip(vm, prefs)
                // an own vehicle knows its engine, range and size
                val own = prefs.vehicle != null
                if (o.vehicle == Vehicle.TRUCK && !own) {
                    FilterChip(true, { editing = OptionField.HEIGHT }, { Text("${stringResource(R.string.truckHeight)}: ${o.truckHeightM?.let(::number) ?: "—"}") }, Modifier.testTag("truckHeight"))
                    FilterChip(true, { editing = OptionField.WEIGHT }, { Text("${stringResource(R.string.truckWeight)}: ${o.truckWeightT?.let(::number) ?: "—"}") }, Modifier.testTag("truckWeight"))
                }
                FilterChip(o.avoidTolls, { vm.setOptions { copy(avoidTolls = !o.avoidTolls) } }, { Text(stringResource(R.string.avoidTolls)) })
                FilterChip(o.avoidHighways, { vm.setOptions { copy(avoidHighways = !o.avoidHighways) } }, { Text(stringResource(R.string.avoidHighways)) })
                if (o.vehicle == Vehicle.CAR && !own) {
                    val engine = stringResource(if (o.electric) R.string.engineElectric else prefs.carFuel.label)
                    ChoiceChip<CarFuel?>(
                        stringResource(R.string.carEngine, engine),
                        o.electric || prefs.carFuel != CarFuel.PETROL,
                        CarFuel.entries.map { it to stringResource(it.label) } + (null to stringResource(R.string.engineElectric)),
                        "carEngine",
                    ) { fuel ->
                        if (fuel == null) editing = OptionField.EV_RANGE else vm.setCarFuel(fuel)
                    }
                    if (o.electric) FilterChip(
                        true,
                        { editing = OptionField.EV_RANGE },
                        { Text("$rangeLabel: $rangeValue") },
                        Modifier.testTag("evRange"),
                        leadingIcon = { OwmIcon(R.drawable.ic_charging, null, size = 16.dp) },
                    )
                }
                if (o.electric) {
                    val locale = LocalLocale.current.platformLocale
                    ChoiceChip(
                        "${stringResource(R.string.evStart)}: ${percent(o.evStartPct, locale)}", o.evStartPct != 100,
                        EV_START_PCT.reversed().map { it to percent(it, locale) }, "evStart",
                    ) { vm.setOptions { copy(evStartPct = it) } }
                    ChoiceChip(
                        "${stringResource(R.string.evReserve)}: ${percent(o.evReservePct, locale)}", o.evReservePct != 20,
                        EV_RESERVE_PCT.map { it to percent(it, locale) }, "evReserve",
                    ) { vm.setOptions { copy(evReservePct = it) } }
                }
                if (o.vehicle.supportsEco) {
                    FilterChip(
                        o.eco,
                        { vm.setOptions { copy(eco = !o.eco) } },
                        { Text(stringResource(R.string.ecoRoute)) },
                        Modifier.testTag("eco"),
                        leadingIcon = { OwmIcon(R.drawable.ic_eco, null, size = 16.dp) },
                    )
                }
            }
            TravelMode.BIKE -> ChoiceChip(stringResource(o.bikeType.label), o.bikeType != BikeType.CITY, BikeType.entries.map { it to stringResource(it.label) }, "bikeType") {
                vm.setOptions { copy(bikeType = it) }
            }
            TravelMode.WALK -> {
                val hike = !prefs.wheelchair && o.walkType == WalkType.HIKE
                if (!prefs.wheelchair) {
                    ChoiceChip(stringResource(o.walkType.label), hike, WalkType.entries.map { it to stringResource(it.label) }, "walkType") {
                        vm.setOptions { copy(walkType = it) }
                    }
                }
                if (hike) {
                    ChoiceChip(
                        "${stringResource(R.string.hikeDifficulty)}: T${o.hikeDifficulty}",
                        true,
                        SAC_LEVELS.map { it to sacLabel(it) },
                        "hikeDifficulty",
                    ) { vm.setOptions { copy(hikeDifficulty = it) } }
                } else {
                    FilterChip(
                        prefs.wheelchair,
                        { vm.setWheelchair(!prefs.wheelchair) },
                        { Text(stringResource(R.string.wheelchairAvoidSteps)) },
                        Modifier.testTag("wheelchair"),
                        leadingIcon = { OwmIcon(R.drawable.ic_accessibility, null, size = 16.dp) },
                    )
                }
            }
        }
        if (!prefs.transit && range != null) {
            FilterChip(
                speed != null,
                { editing = OptionField.SPEED },
                { Text(if (speed == null) speedLabel else "$speedLabel · ${number(speed)}") },
                Modifier.testTag("routeSpeed"),
            )
        }
        if (!prefs.transit) FilterChip(o.avoidFerries, { vm.setOptions { copy(avoidFerries = !o.avoidFerries) } }, { Text(stringResource(R.string.avoidFerries)) })
    }
    when (editing) {
        null -> Unit
        OptionField.SPEED -> if (range != null) NumberDialog(
            title = speedLabel,
            initial = speed?.let(::number).orEmpty(),
            placeholder = stringResource(R.string.speedAuto),
            hint = "${range.first}–${range.last}" + if (mode == TravelMode.CAR) " · ${stringResource(R.string.motorwaySpeedHint)}" else "",
            parse = { text ->
                if (text.isBlank()) 0.0
                else text.replace(',', '.').toDoubleOrNull()?.takeIf { it >= range.first && it <= range.last }
            },
            onDismiss = { editing = null },
        ) { v -> vm.setOptions { copy(speeds = if (v == 0.0) speeds - mode else speeds + (mode to v)) } }
        OptionField.EV_RANGE -> NumberDialog(
            title = rangeLabel,
            initial = if (o.electric) rangeValue.toString() else "",
            hint = "${rangeLimits.first}–${rangeLimits.last}",
            // Clearing an existing range restores the last fuel. A new EV needs a range.
            parse = { t ->
                if (o.electric && t.isBlank()) 0.0
                else t.trim().toIntOrNull()?.takeIf { it in rangeLimits }?.toDouble()
            },
            onDismiss = { editing = null },
        ) { v ->
            // Confirming a rounded miles value unchanged must preserve the exact stored range.
            if (v != rangeValue.toDouble()) vm.setVehicleDetails { copy(evRangeKm = (v * units.kmPerUnit).roundToInt()) }
        }
        else -> {
            val height = editing == OptionField.HEIGHT
            val limits = if (height) TRUCK_HEIGHT else TRUCK_WEIGHT
            NumberDialog(
                title = stringResource(if (height) R.string.truckHeight else R.string.truckWeight),
                initial = (if (height) o.truckHeightM else o.truckWeightT)?.let(::number).orEmpty(),
                hint = "${number(limits.start)}–${number(limits.endInclusive)}",
                parse = { t -> t.replace(',', '.').toDoubleOrNull()?.takeIf { it in limits } },
                onDismiss = { editing = null },
            ) { v -> vm.setVehicleDetails { if (height) copy(truckHeightM = v) else copy(truckWeightT = v) } }
        }
    }
}

/** "20%" or "20 %", as the language writes it. */
private fun percent(n: Int, locale: Locale): String = NumberFormat.getPercentInstance(locale).format(n / 100.0)

/** "4" or "3.8": a dimension as typed. */
internal fun number(v: Double): String = if (v == Math.floor(v)) v.toLong().toString() else v.toString()

/** A chip that opens a menu of choices (the vehicle, the kind of bike). */
@Composable
internal fun <T> ChoiceChip(label: String, selected: Boolean, choices: List<Pair<T, String>>, tag: String, onChoice: (T) -> Unit) {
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
private fun NumberDialog(title: String, initial: String, parse: (String) -> Double?, onDismiss: () -> Unit, placeholder: String? = null, hint: String? = null, onValue: (Double) -> Unit) {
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
                supportingText = hint?.let { { Text(it) } },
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

/** "20–30", or one number when both look the same. */
private fun <T> between(span: Span<T>, format: (T) -> String): String {
    val low = format(span.low)
    val high = format(span.high)
    return if (low == high) low else "$low–$high"
}

/** "≈ 6.1 l petrol · 14 kg CO₂" for the selected car route (web: EvStops.tsx `EnergyLine`). */
@Composable
private fun EnergyLine(route: Route, fuel: CarFuel, locale: Locale, cost: @Composable (Span<Double>, String) -> Unit) {
    val e = energyEstimate(route.maneuvers, false, fuel)
    if (e.amount <= 0) return
    val label = when (fuel) {
        CarFuel.PETROL -> R.string.energyPetrol
        CarFuel.DIESEL -> R.string.energyDiesel
        CarFuel.HYBRID -> R.string.energyHybrid
    }
    val (amount, co2) = formatFuelEstimate(e.amount, e.co2Kg ?: 0.0, locale)
    EnergyText(stringResource(label, amount, co2)) { cost(Span(e.amount, e.amount), amount) }
}

/** "≈ 17–23 kWh" for the selected route of an electric car. */
@Composable
private fun EnergyLine(use: Use, battery: Battery, locale: Locale, cost: @Composable (Span<Double>, String) -> Unit) {
    fun inAll(values: DoubleArray) = (values.lastOrNull() ?: 0.0) / battery.fullM * battery.kwh
    val most = inAll(use.high)
    if (most <= 0) return
    // a tenth only counts on a short trip
    val used = Span(inAll(use.low), most)
    val amount = between(used) { String.format(locale, if (most < 10) "%.1f" else "%.0f", it) }
    EnergyText(stringResource(R.string.energyKwh, amount)) { cost(used, amount) }
}

@Composable
private fun EnergyText(text: String, cost: @Composable () -> Unit) {
    Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("energyLine"), verticalAlignment = Alignment.CenterVertically) {
        OwmIcon(R.drawable.ic_eco, null, size = 16.dp)
        FlowRow(Modifier.padding(start = 6.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), itemVerticalAlignment = Alignment.CenterVertically) {
            Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            cost()
        }
    }
}

/** What the estimate knows about the trip, and what it takes for granted (web: EvStops.tsx `TripBasis`). */
@Composable
private fun TripBasis(trip: TripUse, locale: Locale, modifier: Modifier = Modifier) {
    val climb = if (trip.heights.isEmpty()) stringResource(R.string.evClimbUnknown)
        else stringResource(R.string.evClimb, NumberFormat.getIntegerInstance(locale).format((climbM(trip.heights) / 10).roundToInt() * 10))
    val met = trip.warmth.map { it.tempC }
    fun degrees(c: Double) = "${c.roundToInt()}°"
    val weather = if (met.isEmpty()) stringResource(R.string.evTempAssumed, degrees(ASSUMED_C))
        else stringResource(R.string.evTemp, between(Span(met.min(), met.max()), ::degrees))
    val publishers = trip.warmth.map { if (it.source == "metno") "MET Norway (CC BY 4.0)" else "Deutscher Wetterdienst (CC BY 4.0)" }.distinct()
    val credit = if (publishers.isEmpty()) "" else " " + stringResource(R.string.evForecast, publishers.joinToString(" · "))
    Text(
        licensed(stringResource(R.string.evBasis, climb, weather) + credit),
        modifier.testTag("evBasis"),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

/** Fast chargers to stop at when the range doesn't cover the trip; one tap adds them (web: EvStops.tsx). */
@Composable
private fun EvStops(vm: AppViewModel, plan: EvPlan, via: List<Place>, time: PlannedTime?, options: RouteOptions, strings: AppStrings, locale: Locale) {
    @Composable
    fun note(text: Int, error: Boolean = false, more: String = "") = Text(
        stringResource(text) + more,
        Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("evNote"),
        style = MaterialTheme.typography.bodyMedium,
        color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
    )
    val stops = plan.stops
    // steps of five: the estimate is no better than that
    fun fives(share: Double) = (share * 20).roundToInt() * 5
    fun charge(share: Double) = percent(fives(share), locale)
    val whole = remember(locale) { NumberFormat.getIntegerInstance(locale) }
    // "10–20%", with the sign where the language has it
    fun charge(shares: Span<Double>) = charge(shares.high).replace(whole.format(fives(shares.high)), between(shares) { whole.format(fives(it)) })
    // "20–35 min", "1 h 5 min – 1 h 20 min"
    fun durations(minutes: Span<Int>): String {
        val most = formatDuration(minutes.high * 60.0, strings)
        return if (minutes.low == minutes.high) most
            else if (minutes.high < 60) "${minutes.low}–$most" else "${formatDuration(minutes.low * 60.0, strings)} – $most"
    }
    val use = plan.trip.use
    @Composable
    fun arrival(charges: ChargePlan) = stringResource(R.string.evArrive, charge(charges.arrive)) +
        if (charges.below(options.evReservePct)) " " + stringResource(R.string.evBelowReserve) else ""
    when {
        plan.ready && !plan.needed -> {
            note(R.string.evNoStop, more = " " + arrival(chargePlan(emptyList(), use, options.battery)))
            TripBasis(plan.trip, locale, Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
        }
        !plan.ready || plan.load == Load.LOADING -> StatusRow(stringResource(R.string.evPlanning), loading = true)
        plan.load == Load.ERROR -> note(R.string.evUnavailable, error = true)
        stops == null -> note(R.string.evNoCharger, error = true)
        else -> Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("evStops")) {
            val charges = chargePlan(stops, use, options.battery, plan.charged)
            val existing = plan.charged
            val staysFit = existing.indices.all { i ->
                val at = charges.others[i]
                at.extraMin == 0 && (at.minutes != null || existing[i].stayMin == null)
            }
            val unknown = charges.others.any { it.minutes == null }
            @Composable
            fun details(powerKw: Double?, alongM: Double, at: Charge, timed: Boolean = false) = listOfNotNull(
                powerKw?.let { "${number(it)} kW" },
                stringResource(R.string.evAfter, displayDistance(alongM, locale)),
                at.minutes?.let { stringResource(R.string.evChargeMin, between(it, whole::format)) },
                if (timed && at.minutes == null) null else stringResource(R.string.evFromTo, charge(at.arrive), charge(Span(at.leave, at.leaveHigh))),
            ).joinToString(" · ")
            if (stops.isEmpty()) {
                if (staysFit) Text(stringResource(R.string.evCovered), Modifier.testTag("evNote"), style = MaterialTheme.typography.bodyMedium)
            } else {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    OwmIcon(R.drawable.ic_charging, null, size = 16.dp)
                    Text(stringResource(R.string.evStopsN, stops.size.toString()), Modifier.padding(start = 6.dp), style = MaterialTheme.typography.titleSmall)
                }
                stops.forEachIndexed { i, s ->
                    val name = s.location.name ?: s.location.operator ?: stringResource(R.string.charging)
                    val what = details(s.powerKw, s.alongM, charges.stops[i])
                    Text("${i + 1}. $name · $what", Modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodyMedium)
                }
            }
            // Existing stops are already in the trip. Only suggestions get a number and an Add button.
            existing.forEachIndexed { i, s ->
                val at = charges.others[i]
                Text(details(s.charger?.powerKw, s.alongM, at, s.stayMin != null), Modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodyMedium)
                val warning = when {
                    at.extraMin > 0 -> stringResource(R.string.evStayShort, whole.format(at.extraMin))
                    s.stayMin != null && at.minutes == null -> stringResource(R.string.evStayUnknown)
                    else -> null
                }
                if (warning != null) Text(warning, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
            }
            if (unknown) note(R.string.evTimeUnknown, more = if (staysFit) " " + arrival(charges) else "")
            else if (staysFit) {
                val total = charges.stoppedMinutes(via, existing, stops, plan.route, time)
                val duration = if (total == null) "" else {
                    val driveMin = (plan.route.timeS / 60).roundToInt()
                    val label = if (via.any { it.visit != null }) R.string.evTotalStays else R.string.evTotal
                    stringResource(label, durations(total), durations(Span(driveMin + total.low, driveMin + total.high))) + " "
                }
                Text(
                    duration + arrival(charges),
                    Modifier.padding(top = 6.dp),
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            if (stops.isNotEmpty()) TextButton(onClick = vm::addEvStops, enabled = via.size + stops.size <= MAX_STOPS, modifier = Modifier.testTag("evAddStops")) {
                OwmIcon(R.drawable.ic_plus, null, size = 16.dp)
                Text(stringResource(R.string.evAddStops), Modifier.padding(start = 6.dp))
            }
            if (staysFit) Text(stringResource(R.string.evAssumes, percent(options.evStartPct, locale), percent(options.evReservePct, locale)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            TripBasis(plan.trip, locale, Modifier.padding(top = 4.dp))
            // the stations' publishers, linked (the BFE's terms ask for the source)
            val sources = stops.map { it.location.source } + plan.charged.mapNotNull { it.charger?.source }
            if (sources.isNotEmpty()) Text(licensed(chargingSourcesLine(sources)), Modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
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
    val canAvoid = ui.planned.any { it.kind == TrafficEventKind.CLOSURE && it.routable }
    if (canAvoid || o.avoidPlanned) {
        FilterChip(
            o.avoidPlanned,
            { vm.setOptions { copy(avoidPlanned = !o.avoidPlanned) } },
            { Text(stringResource(R.string.avoidPlanned)) },
            Modifier.padding(horizontal = 16.dp).testTag("avoidPlanned"),
        )
    }
    val avoided = route.plannedAvoided ?: 0
    when {
        route.plannedImpossible -> line(stringResource(R.string.avoidPlannedImpossible), "plannedImpossible", MaterialTheme.colorScheme.error)
        avoided > 0 -> line(
            if (avoided == 1) stringResource(R.string.avoidPlannedOne) else stringResource(R.string.avoidPlannedN, avoided.toString()),
            "plannedAvoided",
            MaterialTheme.colorScheme.primary,
        )
    }
    if (ui.planned.any { it.kind == TrafficEventKind.CLOSURE && !it.routable }) {
        val mixed = canAvoid || avoided > 0
        line(stringResource(if (mixed) R.string.someClosuresInfoOnly else R.string.closuresInfoOnly), "closuresInfoOnly")
    }
    val shown = distinctPlanned(ui.planned, strings)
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
private fun ModeTabs(prefs: Prefs, ui: UiState, strings: AppStrings, onMode: (TravelMode) -> Unit, onTransit: () -> Unit) {
    val count = TravelMode.entries.size + 1
    val comparing = ui.modeTimesFor != null || ui.routeLoad == RouteLoad.LOCATING
    val stops = ui.stopsToReach(stringResource(R.string.roundTripPoint))
    val partWay = stringResource(R.string.modePartWay)
    fun timeOf(key: String): String? {
        val time = ui.modeTimes[key] ?: return if (key in ui.modeTimes) "–" else null
        // Ignore the points used to shape a loop. A GPS start counts even while the route is loading.
        if (comparing && time.missed.any { it == 0 || stops.getOrNull(it) != null }) return partWay
        return formatDuration(time.seconds, strings)
    }
    // Reserve both lines while estimates load so a wrapped time doesn't move the tabs. Keep pending times out of TalkBack.
    val pending = if (comparing) "" else null
    // the brand's green, as everything chosen in the app (routes, chips, switches)
    val colors = SegmentedButtonDefaults.colors(
        activeContainerColor = MaterialTheme.colorScheme.primaryContainer,
        activeContentColor = MaterialTheme.colorScheme.onPrimaryContainer,
        activeBorderColor = MaterialTheme.colorScheme.outline,
        inactiveBorderColor = MaterialTheme.colorScheme.outline,
    )
    // Leave room for the comparison even in the narrow side panel.
    val padding = PaddingValues(horizontal = 4.dp, vertical = 8.dp)
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp).height(IntrinsicSize.Min)) {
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
                colors = colors,
                contentPadding = padding,
                icon = {},
                // the chosen one is wider: its name is written out
                modifier = Modifier.fillMaxHeight().weight(if (chosen) 1.8f else 1f).testTag("mode-${mode.name}").semantics { contentDescription = listOfNotNull(name, time).joinToString(", ") },
            ) { ModeLabel(mode.icon, name, chosen, time ?: pending) }
        }
        val name = stringResource(R.string.transit)
        val time = timeOf(TRANSIT_TAB)
        SegmentedButton(
            selected = prefs.transit,
            onClick = onTransit,
            shape = SegmentedButtonDefaults.itemShape(count - 1, count),
            colors = colors,
            contentPadding = padding,
            icon = {},
            modifier = Modifier.fillMaxHeight().weight(if (prefs.transit) 1.8f else 1f).testTag("mode-TRANSIT").semantics { contentDescription = listOfNotNull(name, time).joinToString(", ") },
        ) { ModeLabel(R.drawable.ic_train, stringResource(R.string.transitShort), prefs.transit, time ?: pending) }
    }
}

@Composable
internal fun ModeLabel(icon: Int, name: String, chosen: Boolean, time: String?) {
    // the tab's description already says the name and the time: read once, not twice
    Column(Modifier.clearAndSetSemantics {}, horizontalAlignment = Alignment.CenterHorizontally) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OwmIcon(icon, null, size = 18.dp)
            // four names don't fit a phone's width: the icons tell the others apart
            if (chosen) Text(name, Modifier.padding(start = 6.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (time != null) Text(time, style = MaterialTheme.typography.labelSmall, textAlign = TextAlign.Center, minLines = 2)
    }
}

/** The system's clock dialog, on the clocks of a zone; the day stays the one of `current` (today without one). */
internal fun pickTime(context: Context, current: Long?, zone: ZoneId, onPicked: (Long) -> Unit) {
    val at = Calendar.getInstance(TimeZone.getTimeZone(zone)).apply { current?.let { timeInMillis = it } }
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

internal fun pickDate(context: Context, current: Long, zone: ZoneId, onPicked: (Long) -> Unit) {
    val at = Calendar.getInstance(TimeZone.getTimeZone(zone)).apply { timeInMillis = current }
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

// Read the fade in the drawing layer so refreshing a route doesn't recompose its cards
// or footer every frame. As with Modifier.alpha, only clip while the content is dimmed.
private fun Modifier.routeDim(dim: State<Float>) = graphicsLayer {
    alpha = dim.value
    clip = alpha != 1f
}

/** Litres to a tenth. An electric car's use isn't known as well (web: routeEnergy.ts). */
private fun energyNumber(tenths: Int, electric: Boolean, locale: Locale) =
    String.format(locale, if (electric && tenths % 10 == 0) "%.0f" else "%.1f", tenths / 10.0)

@Composable
private fun energySavingText(saving: EnergySaving, electric: Boolean, locale: Locale): String {
    val amount = energyNumber(saving.tenthsLess, electric, locale)
    val less = stringResource(if (electric) R.string.lessKwh else R.string.lessLitres, amount)
    val time = when {
        saving.minutesExtra < 0 -> stringResource(R.string.driveFaster, -saving.minutesExtra)
        saving.minutesExtra > 0 -> stringResource(R.string.driveSlower, saving.minutesExtra)
        else -> stringResource(R.string.sameDriveTime)
    }
    return "$less · $time"
}

@Composable
private fun RouteResults(vm: AppViewModel, ui: UiState, prefs: Prefs, strings: AppStrings, locale: Locale, enabled: Boolean) {
    // dimmed while they are being replaced: still there to read, not there to start
    val dim = animateFloatAsState(if (enabled) 1f else 0.5f, label = "routesDim")
    // (dimmed and lit up gently; more or fewer routes, the list grows or shrinks)
    if (ui.routes.any { it.baselineTimeS != null }) LaunchedEffect(prefs.serverUrl, ui.trafficCountries == null) { vm.loadTrafficCountries() }
    Column(Modifier.routeDim(dim).animateContentSize()) {
        // (a trip with stops has one route)
        val departure = ui.route?.departAt ?: if (withOuting(ui, prefs)) null else vm.currentMinute()
        val times = departure?.let { ui.stopTimes(prefs, it) }
        val driving = ui.routes.size > 1 && ui.route?.mode == TravelMode.CAR
        val fastest = if (driving) ui.routes.fastestRouteIndex() else fastestIndex(ui.routes.map { it.timeS })
        val shortest = if (driving) ui.routes.shortestRouteIndex() else -1
        val options = prefs.routing
        val use = ui.ev?.takeIf { it.route === ui.route }?.trip?.use
        val energy = remember(IdentityKey(ui.routes), ui.selectedRoute, options, prefs.carFuel, use, enabled) {
            if (enabled) routeEnergy(ui.routes, ui.selectedRoute, options, prefs.carFuel, use) else null
        }
        // A driver can choose before the primary comparison arrives.
        val selected = ui.route
        val server = ui.routeServer
        if (enabled && ui.selectedRoute > 0 && server != null && selected != null &&
            selected.baselineTimeS == null && ui.routes.first().baselineTimeS != null
        ) {
            LaunchedEffect(IdentityKey(selected.shape), server) { vm.compareAlternative(ui.routes, ui.selectedRoute, server) }
        }
        ui.routes.forEachIndexed { i, route ->
            val traffic = remember(IdentityKey(route.shape), route.timeS, route.baselineTimeS, ui.trafficCountries) {
                trafficSummary(route, ui.trafficCountries)
            }
            RouteCard(
                route, i, selected = i == ui.selectedRoute, choice = ui.routes.size > 1,
                fastest = i == fastest, shortest = i == shortest, strings = strings,
                locale = locale, enabled = enabled, traffic = traffic,
                estimate = energy?.tenths?.get(i)?.let {
                    stringResource(if (options.electric) R.string.energyKwh else R.string.energyLitres, energyNumber(it, options.electric, locale))
                },
                saving = energy?.saving?.takeIf { it.index == i }?.let { energySavingText(it, options.electric, locale) },
                departure = route.departAt ?: departure, times = times.takeIf { ui.via.isNotEmpty() },
            ) { vm.selectRoute(i) }
        }
        if (withOuting(ui, prefs)) OutingCard(vm, ui)
        ui.route?.takeIf { it.mode == TravelMode.CAR && !ui.offline }?.let { route ->
            RouteZones(vm.routeZones.collectAsStateWithLifecycle().value, route, locale)
        }
        ui.route?.let { route -> route.elevation?.let { ElevationChart(vm, route, it, locale) } }
        ui.route?.let { route ->
            val o = prefs.routing
            val hike = route.mode == TravelMode.WALK && !o.wheelchair && o.walkType == WalkType.HIKE
            if (ui.routeServer == prefs.serverUrl && (!ui.offline || route.mode == TravelMode.BIKE)) {
                RoadBreakdownChart(vm, route, locale, prefs.serverUrl, enabled, ui.offline, hikeDifficulty = if (hike) o.hikeDifficulty else null)
            }
        }
        ui.route?.let { route ->
            val o = prefs.routing
            val ev = ui.ev?.takeIf { it.route === route }
            // (the litres are a car's: a motorcycle's money would be wrong by half)
            @Composable
            fun cost(energy: PaidEnergy, used: Span<Double>, amount: String) {
                if (o.vehicle == Vehicle.CAR) TripCost(vm, prefs.tripPrices, route, energy, used, amount, online = !ui.offline, locale)
            }
            if (o.electric) ev?.let { EnergyLine(it.trip.use, o.battery, locale) { used, amount -> cost(PaidEnergy.ELECTRIC, used, amount) } }
            else if (route.mode == TravelMode.CAR && o.vehicle != Vehicle.TRUCK) {
                val fuel = if (o.vehicle == Vehicle.CAR) prefs.carFuel else CarFuel.PETROL
                EnergyLine(route, fuel, locale) { used, amount -> cost(fuel.paid, used, amount) }
            }
            ev?.let { plan ->
                val time = times?.firstOrNull()?.let { PlannedTime(ui.tripTime ?: it.leave, ui.tripTime != null && ui.arriveBy) }
                EvStops(vm, plan, ui.via, time, o, strings, locale)
            }
            if (route.mode == TravelMode.WALK && o.wheelchair && hasSteps(route)) {
                Text(
                    stringResource(R.string.wheelchairSteps),
                    Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("wheelchairSteps"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error,
                )
            }
            // the router knows steps, but no kerbs, widths or slopes (docs/accessibility.md)
            if (route.mode == TravelMode.WALK && o.wheelchair) {
                Text(
                    stringResource(R.string.wheelchairUnchecked),
                    Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("wheelchairUnchecked"),
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            if (route.usesMotorwayDespitePreference(o)) {
                Text(
                    stringResource(R.string.routeUsesMotorway),
                    Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("routeUsesMotorway"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        ui.routeWarnings?.let { PointWarnings(it, strings.language) }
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
        // (Start and Steps are in the footer pinned below the panel)
        if (ui.route != null) RouteActions(vm, ui, prefs.mode, enabled)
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
        AlongName(vm, along)
        val note = when {
            along?.load != Load.DONE || along.places.isEmpty() -> null
            !along.complete -> stringResource(R.string.alongPartial)
            along.total > along.places.size -> stringResource(R.string.alongSome, along.places.size, along.total)
            else -> null
        }
        note?.let {
            Text(it, Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("alongNote"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        when {
            along == null -> Unit
            along.load == Load.LOADING -> StatusRow(stringResource(R.string.searchingAlong), loading = true)
            along.load == Load.ERROR ->
                StatusRow(stringResource(if (along.tooManyRequests) R.string.tooManyRequests else R.string.searchError), onRetry = vm::retryAlong)
            along.places.isEmpty() && !along.complete -> StatusRow(stringResource(R.string.alongPartial), onRetry = vm::retryAlong)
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
                            append(stringResource(R.string.alongAt, displayDistance(found.alongM, locale)))
                            // What the stop costs. How far off the route it is only says little: an exit can be far away.
                            val seconds = along.detours[found.place.id]
                            val unknown = found.place.id in along.detours || ui.route?.onPhone == true
                            if (seconds != null) append(" · ").append(stringResource(R.string.minutesShort, "+${(seconds / 60).roundToInt()}"))
                            else if (unknown && found.offRouteM > 150) append(" · ").append(stringResource(R.string.offRoute, displayDistance(found.offRouteM, locale)))
                        }
                        Text(where, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        found.place.facility?.let { f ->
                            val details = listOfNotNull(f.location.takeUnless { it == found.place.name }, facilityLine(f))
                            Text(details.filter { it.isNotBlank() }.joinToString(" · "), style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    IconButton(onClick = { vm.addAlongStop(found) }, enabled = !full, modifier = Modifier.testTag("alongAdd")) {
                        OwmIcon(R.drawable.ic_plus, stringResource(R.string.addAsStop) + ": " + found.place.name, size = 20.dp)
                    }
                }
            }
        }
        val facilities = along?.places.orEmpty().mapNotNull { it.place.facility?.credit }.distinct()
        if (facilities.isNotEmpty()) {
            Text(licensed(facilities.joinToString(" · ")), Modifier.padding(16.dp), style = MaterialTheme.typography.bodySmall)
        }
        val chargers = along?.places.orEmpty().mapNotNull { it.charging }
        if (chargers.isNotEmpty()) {
            val credits = listOf(chargingSourcesLine(chargers.map { it.source })) + chargers.mapNotNull { it.publisher }.distinct()
            Text(
                licensed(credits.joinToString("; ")), Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/** The box for a chain, a name or any other kind of place. */
@Composable
private fun AlongName(vm: AppViewModel, along: AlongSearch?) {
    var text by rememberSaveable { mutableStateOf(along?.text.orEmpty()) }
    // a chip chosen replaces what was typed
    LaunchedEffect(along?.category) { if (along?.category != null) text = "" }
    val submit = { vm.searchAlong(text) }
    OutlinedTextField(
        value = text,
        onValueChange = {
            text = it
            // what is listed is no longer what the box says
            if (along != null) vm.searchAlong("")
        },
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag("alongName"),
        placeholder = { Text(stringResource(R.string.alongName), maxLines = 1, overflow = TextOverflow.Ellipsis) },
        singleLine = true,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { submit() }),
        trailingIcon = {
            IconButton(onClick = submit, enabled = text.isNotBlank(), modifier = Modifier.testTag("alongSearch")) {
                OwmIcon(R.drawable.ic_search, stringResource(R.string.searchAlongDrive))
            }
        },
    )
}

/**
 * The quickest of several routes (web: DirectionsPanel.tsx `fastestIndex`). The router ranks by
 * cost, and an alternative found later can be quicker than its first. -1 for a single route, or
 * when the next is less than a minute slower: "fastest" next to the same time says nothing.
 */
internal fun fastestIndex(timesS: List<Double>): Int {
    if (timesS.size < 2) return -1
    val best = timesS.indices.minBy { timesS[it] }
    val next = timesS.filterIndexed { i, _ -> i != best }.min()
    return if (next - timesS[best] >= 60) best else -1
}

@Composable
private fun RouteCard(
    route: Route,
    index: Int,
    selected: Boolean,
    choice: Boolean,
    fastest: Boolean,
    shortest: Boolean,
    strings: AppStrings,
    locale: Locale,
    enabled: Boolean,
    traffic: TrafficSummary?,
    estimate: String?,
    saving: String?,
    departure: Long?,
    /** When it is at its stops, on a trip with stops. */
    times: List<StopTime>?,
    onClick: () -> Unit,
) {
    val stayS = times.stayedS()
    // several: one to choose, the chosen one green and outlined; a single one only to read
    val chosen = selected && choice
    val border by animateColorAsState(if (chosen) MaterialTheme.colorScheme.primary else Color.Transparent, label = "routeBorder")
    val pick = if (choice) {
        Modifier.semantics { this.selected = selected }
            .clip(MaterialTheme.shapes.large)
            .selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)
    } else {
        Modifier
    }
    Surface(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag("route-$index").then(pick),
        shape = MaterialTheme.shapes.large,
        color = if (chosen) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainer,
        border = BorderStroke(1.5.dp, border),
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
                if (departure != null) Text(
                    if (at != null && stayS == 0) clockSpan(context, at, route.startZone, at + (route.timeS * 1000).toLong(), route.endZone)
                    else {
                        val arrival = arrivalClock(context, route, times, departure)
                        if (at != null) "${clockSpan(context, at, route.startZone)} – $arrival" else stringResource(R.string.arriveAround, arrival)
                    },
                    Modifier.testTag("routeClock"),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(displayDistance(route.lengthM, locale), color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (fastest) Text(stringResource(R.string.fastest), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                if (shortest) Text(stringResource(R.string.shortest), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            }
            val notes = buildList {
                if (stayS >= 60) add(stringResource(R.string.atStops, formatDuration(stayS.toDouble(), strings)))
                if (estimate != null) add(estimate)
                if (route.via.isNotEmpty()) add("${stringResource(R.string.viaRoads)} ${viaNames(route)}")
                if (route.hasToll) add(stringResource(R.string.routeHasToll))
                if (route.hasFerry) add(stringResource(R.string.routeHasFerry))
                if (route.crossesBorder) add(stringResource(R.string.routeCrossesBorder))
            }
            if (notes.isNotEmpty()) Text(notes.joinToString(" · "), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (saving != null) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    OwmIcon(R.drawable.ic_eco, null, size = 16.dp, tint = MaterialTheme.colorScheme.primary)
                    Text(saving, Modifier.padding(start = 6.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary)
                }
            }
            if (route.timeRestricted) {
                Text(
                    stringResource(R.string.routeTimeRestricted),
                    Modifier.testTag("routeTimeRestricted"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error,
                )
            }
            if (route.passesClosure) {
                Text(
                    stringResource(R.string.routePassesClosure),
                    Modifier.testTag("routePassesClosure"),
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
            route.avoidedClosure?.let {
                Text(
                    avoidedClosureText(it),
                    Modifier.testTag("avoidedClosure"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            // computed on the phone: nothing known of the traffic
            if (route.trafficIncomplete) {
                Text(
                    stringResource(R.string.routeTrafficIncomplete),
                    Modifier.testTag("routeTrafficIncomplete"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error,
                )
            } else if (!route.onPhone) {
                when (traffic) {
                    is TrafficSummary.Delay -> Text(
                        stringResource(R.string.trafficDelay, traffic.minutes.toString()),
                        Modifier.testTag("trafficDelay"),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.error,
                    )
                    TrafficSummary.NoDelay -> if (route.avoidedClosure == null) Text(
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
    val profileKey = IdentityKey(profile)
    val shapeKey = IdentityKey(route.shape)
    var hover by remember(profileKey, shapeKey) { mutableStateOf<Int?>(null) }
    fun hoverAt(x: Float, width: Int) {
        if (width <= 0 || total <= 0) return
        hover = profile.nearestSample(x / width * total)
    }
    val cum = remember(shapeKey) { cumulative(route.shape) }
    DisposableEffect(hover, shapeKey, profileKey) {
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
                .pointerInput(profileKey, shapeKey) {
                    // Keep the press and drag together so cancelling the press can't erase the
                    // first sideways move. A vertical scroll cancels the wait for that move.
                    awaitEachGesture {
                        val down = awaitFirstDown()
                        down.consume()
                        hoverAt(down.position.x, size.width)
                        try {
                            val start = awaitHorizontalPointerSlopOrCancellation(down.id, down.type) { change, _ ->
                                change.consume()
                            } ?: return@awaitEachGesture
                            hoverAt(start.position.x, size.width)
                            horizontalDrag(start.id) { change ->
                                change.consume()
                                hoverAt(change.position.x, size.width)
                            }
                        } finally {
                            hover = null
                        }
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
            if (i != null) "${displayDistance(profile.distancesM[i], locale)} · ${Math.round(profile.heightsM[i])} m" else range,
            Modifier.testTag("elevationReadout"),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/** The settings a trip is shown with: a trip opened from a link shows (and is planned with) the link's options. */
internal fun tripPrefs(ui: UiState, settings: Prefs): Prefs =
    ui.linkOptions?.let {
        settings.copy(
            routeOptions = it.copy(wheelchair = false, regionalOnly = false), wheelchair = it.wheelchair,
            regionalOnly = it.regionalOnly, carFuel = ui.linkFuel ?: settings.carFuel,
        )
    } ?: settings

/**
 * A walk or ride with an Outing: it starts when the Outing's Approach arrives, not now, and
 * the Outing card says when, so the route's own "arrive" is left out (web: `outingRoute`).
 */
internal fun withOuting(ui: UiState, prefs: Prefs): Boolean = ui.outing != null && !prefs.transit && prefs.mode != TravelMode.CAR

/** Whether the panel has the route summary pinned at its bottom (directions by car, bike, on foot). */
internal fun hasDirectionsFooter(ui: UiState, prefs: Prefs): Boolean = ui.panel == Panel.DIRECTIONS && !prefs.transit

/**
 * The chosen route and "Start", pinned to the bottom of the panel (a phone's sheet at any
 * height, a side panel, the flat half of a foldable): time, distance and arrival, Start, Steps.
 */
@Composable
internal fun DirectionsFooter(vm: AppViewModel, ui: UiState, prefs: Prefs, modifier: Modifier) {
    val reloading = keepsRoutesShown(ui.routeLoad, ui.routes.size, prefs.transit)
    val current = ui.route.takeIf { ui.routeLoad == RouteLoad.READY || reloading }
    // the last one while it goes away
    var shown by remember { mutableStateOf(current) }
    if (current != null) shown = current
    AnimatedVisibility(
        visible = current != null,
        modifier = modifier,
        // Give Start its full hit area immediately. Expanding the footer a frame
        // at a time kept restarting the sheet's spring as its available room changed.
        enter = EnterTransition.None,
        exit = fadeOut(tween(120)) + shrinkVertically(tween(200)),
    ) {
        val route = shown ?: return@AnimatedVisibility
        val context = LocalContext.current
        val strings = vm.strings
        val locale = Locale.forLanguageTag(strings.locale)
        val enabled = current != null && !reloading
        val dim = animateFloatAsState(if (enabled) 1f else 0.5f, label = "footerDim")
        Surface(color = MaterialTheme.colorScheme.surface) {
            Column {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                FooterControls(vm, prefs.simulate, enabled, dim) {
                    // a trip planned ahead arrives after its own departure, not after now
                    val arrival = if (withOuting(ui, prefs)) null else {
                        val departure = route.departAt ?: vm.currentMinute()
                        arrivalClock(context, route, ui.stopTimes(prefs, departure), departure)
                    }
                    // Keep the distance and arrival together below the duration when the panel is narrow.
                    FlowRow(
                        Modifier.fillMaxWidth().testTag("routeSummary").semantics(mergeDescendants = true) {},
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        itemVerticalAlignment = Alignment.Bottom,
                    ) {
                        Text(
                            formatDuration(route.timeS, strings),
                            style = MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.SemiBold,
                            color = if (route.trafficDelayS != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            if (arrival == null) displayDistance(route.lengthM, locale)
                            else "${displayDistance(route.lengthM, locale)} · ${stringResource(R.string.arriveAround, arrival)}",
                            Modifier.padding(bottom = 2.dp),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    // a trip planned from elsewhere: Start guides from where the phone is, not from
                    // there (a simulated drive does start there)
                    val from = ui.from?.takeIf { !it.isMyLocation && !prefs.simulate && ui.activeTrack == null }
                    if (from != null) {
                        Text(
                            stringResource(R.string.startsFromHere, from.name),
                            Modifier.padding(top = 4.dp).testTag("startsFromHere"),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    // right below the time it is about (not for a trip that was changed since)
                    if (enabled) {
                        for (i in route.wheelchairEnds) {
                            val place = if (i == 0) ui.from else ui.to
                            Text(
                                stringResource(R.string.wheelchairNearbyPath, place?.name ?: stringResource(R.string.myLocation)),
                                Modifier.padding(top = 4.dp),
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                        MissedStopLine(route, ui, tripPrefs(ui, prefs).routing, locale)
                    }
                    FooterWarning(vm, ui, tripPrefs(ui, prefs), route, enabled)
                }
            }
        }
    }
}

@Composable
private fun FooterControls(vm: AppViewModel, simulate: Boolean, enabled: Boolean, dim: State<Float>, details: @Composable () -> Unit) {
    Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp).routeDim(dim)) {
        // Measure the buttons first. If the details need to scroll, show the warning
        // next to Start first, even when it arrives after the route.
        // When the details fit, a swipe here still drags the phone's sheet.
        val scroll = rememberScrollState()
        Column(Modifier.weight(1f, fill = false).verticalScroll(scroll, enabled = scroll.maxValue > 0, reverseScrolling = true)) { details() }
        val padding = PaddingValues(horizontal = 12.dp, vertical = 8.dp)
        FlowRow(
            Modifier.fillMaxWidth().padding(top = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
            verticalArrangement = Arrangement.spacedBy(4.dp),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Button(
                onClick = { vm.startNavigation() },
                Modifier.weight(1f).heightIn(min = 48.dp).testTag("startButton"),
                enabled = enabled, contentPadding = padding,
            ) {
                OwmIcon(R.drawable.ic_navigation, null, size = 18.dp)
                Text(
                    stringResource(if (simulate) R.string.startSimulated else R.string.start),
                    Modifier.padding(start = 8.dp), textAlign = TextAlign.Center,
                )
            }
            OutlinedButton(
                onClick = vm::showSteps,
                Modifier.heightIn(min = 48.dp).testTag("stepsButton"),
                enabled = enabled, contentPadding = padding,
            ) {
                Text(stringResource(R.string.steps))
            }
        }
    }
}

/** Feeds list one site per direction or stretch: the same title and dates once (the panel's list, the footer's count). */
internal fun distinctPlanned(planned: List<TrafficEvent>, strings: AppStrings): List<TrafficEvent> =
    planned.distinctBy { "${eventTitle(it, strings)}|${it.direction.orEmpty()}|${it.endsAt.orEmpty()}" }

@Composable
private fun avoidedClosureText(event: TrafficEvent): String {
    val road = event.road?.takeIf { it.isNotBlank() }
    val label = if (road == null) stringResource(R.string.avoidsAClosure) else stringResource(R.string.avoidsClosure, road)
    val cause = event.cause?.let(::eventCause) ?: return label
    return "$label · ${stringResource(causeLabel(cause))}"
}

// Valhalla takes "avoid" as a preference (web: DirectionsPanel.tsx).
private fun Route.usesMotorwayDespitePreference(options: RouteOptions) =
    mode == TravelMode.CAR && options.avoidHighways && hasHighway

/** The footer warning: shown short, said in full. */
private data class FooterNote(val icon: Int, val text: String, val said: String, val serious: Boolean)

/**
 * What may decide whether the chosen route can be taken at all, beside Start (the details are in
 * the panel above, at a phone sheet's lower stops out of sight): the most pressing one
 * (the order: `pickFooterWarning`).
 */
@Composable
private fun FooterWarning(vm: AppViewModel, ui: UiState, prefs: Prefs, route: Route, enabled: Boolean) {
    val zone = if (route.mode == TravelMode.CAR && !ui.offline) vm.routeZones.collectAsStateWithLifecycle().value.firstOrNull() else null
    val planned = route.departAt != null
    val events = if (planned) distinctPlanned(ui.planned, vm.strings) else ui.incidents
    // (the plan of this route, and only when its range doesn't cover it)
    val ev = ui.ev?.takeIf { it.route === route && it.needed }
    val reports = events.size
    val wheelchairWalk = route.mode == TravelMode.WALK && prefs.routing.wheelchair
    val grade = if (route.mode == TravelMode.BIKE && ui.routeServer == prefs.serverUrl) {
        rememberRoadBreakdown(vm, route, prefs.serverUrl, enabled, ui.offline)?.mountainGrade
    } else null
    val kind = pickFooterWarning(
        timeRestricted = route.timeRestricted,
        passesClosure = route.passesClosure,
        trafficIncomplete = route.trafficIncomplete,
        stepsOnStepFree = wheelchairWalk && hasSteps(route),
        mountainPath = grade != null,
        plannedImpossible = route.plannedImpossible,
        closure = events.any { it.kind == TrafficEventKind.CLOSURE },
        evLoad = ev?.load,
        evStops = ev?.stops?.size,
        reports = reports,
        zone = zone != null,
        crossesBorder = route.crossesBorder,
        wheelchairWalk = wheelchairWalk,
        motorway = route.usesMotorwayDespitePreference(prefs.routing),
        // A failed request can leave the phone routing without an offline badge.
        localDrive = !ui.offline && route.onPhone && route.mode.motorised,
    )
    @Composable
    fun same(text: Int, icon: Int = R.drawable.ic_warning, serious: Boolean = false) =
        stringResource(text).let { FooterNote(icon, it, it, serious) }
    val note = when (kind) {
        FooterKind.TIME_RESTRICTED -> FooterNote(
            R.drawable.ic_warning, stringResource(R.string.routeTimeRestrictedShort), stringResource(R.string.routeTimeRestricted), serious = true,
        )
        FooterKind.PASSES_CLOSURE -> FooterNote(
            R.drawable.ic_warning, stringResource(R.string.routePassesClosureShort), stringResource(R.string.routePassesClosure), serious = true,
        )
        FooterKind.STEPS -> FooterNote(
            R.drawable.ic_warning, stringResource(R.string.wheelchairStepsShort), stringResource(R.string.wheelchairSteps), serious = true,
        )
        FooterKind.MOUNTAIN_PATH -> grade?.let {
            FooterNote(
                R.drawable.ic_mountain, stringResource(R.string.bikeMountainPathShort, "T$it"),
                stringResource(R.string.bikeMountainPath, sacLabel(it)), serious = true,
            )
        }
        FooterKind.PLANNED_IMPOSSIBLE -> FooterNote(
            R.drawable.ic_warning, stringResource(R.string.avoidPlannedImpossibleShort), stringResource(R.string.avoidPlannedImpossible), serious = true,
        )
        // (near: the reports are those within reach of the line, the other carriageway included)
        FooterKind.CLOSURE -> same(R.string.closureOnRoute, serious = true)
        FooterKind.WHEELCHAIR_UNCHECKED -> FooterNote(
            R.drawable.ic_warning, stringResource(R.string.wheelchairUncheckedShort), stringResource(R.string.wheelchairUnchecked), serious = false,
        )
        FooterKind.TRAFFIC_INCOMPLETE -> FooterNote(
            R.drawable.ic_warning, stringResource(R.string.routeTrafficIncompleteShort), stringResource(R.string.routeTrafficIncomplete), serious = true,
        )
        FooterKind.BORDER -> same(R.string.routeCrossesBorder)
        FooterKind.MOTORWAY -> same(R.string.routeUsesMotorway)
        FooterKind.EV_NO_CHARGER -> FooterNote(
            R.drawable.ic_charging, stringResource(R.string.evNoChargerShort), stringResource(R.string.evNoCharger), serious = true,
        )
        // suggested: they are on the trip only once added (the panel's "Add them to the route")
        FooterKind.EV_SUGGESTED -> (ev?.stops?.size ?: 0).let { n ->
            if (n == 1) stringResource(R.string.evStopSuggestedOne) else stringResource(R.string.evStopsSuggested, n.toString())
        }.let {
            FooterNote(R.drawable.ic_charging, it, it, serious = false)
        }
        FooterKind.ON_PHONE -> same(R.string.routeOnPhone)
        FooterKind.REPORTS -> when {
            planned && reports == 1 -> stringResource(R.string.plannedOneOnRoute)
            planned -> stringResource(R.string.plannedOnRoute, reports.toString())
            reports == 1 -> stringResource(R.string.trafficIncidentOnRoute)
            else -> stringResource(R.string.trafficIncidentsOnRoute, reports.toString())
        }.let { FooterNote(R.drawable.ic_warning, it, it, serious = false) }
        FooterKind.EV_CHECKING -> same(R.string.evCheckingShort, R.drawable.ic_charging)
        FooterKind.EV_UNAVAILABLE -> FooterNote(
            R.drawable.ic_charging, stringResource(R.string.evUnavailableShort), stringResource(R.string.evUnavailable), serious = false,
        )
        FooterKind.ZONE -> zone?.let { z ->
            FooterNote(
                R.drawable.ic_leaf,
                "${z.name} · ${stringResource(lezRuleOf(z))}",
                "${stringResource(R.string.lezOnRoute, z.name)} · ${stringResource(lezRuleOf(z))}",
                serious = false,
            )
        }
        null -> route.avoidedClosure?.let {
            val text = avoidedClosureText(it)
            FooterNote(R.drawable.ic_route, text, text, serious = false)
        }
    }
    // (the zones and reports come a moment after the route: faded in, not jumping in)
    var shown by remember { mutableStateOf(note) }
    if (note != null) shown = note
    AnimatedVisibility(visible = note != null, enter = fadeIn(tween(180)) + expandVertically(tween(220)), exit = fadeOut(tween(120)) + shrinkVertically(tween(200))) {
        val n = shown ?: return@AnimatedVisibility
        val color = if (n.serious) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant
        Row(
            // (said when it appears or changes: it comes a moment after the route)
            Modifier.fillMaxWidth().padding(top = 4.dp).testTag("footerWarning").clearAndSetSemantics {
                contentDescription = n.said
                liveRegion = LiveRegionMode.Polite
            },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OwmIcon(n.icon, null, size = 16.dp, tint = color)
            Text(n.text, Modifier.padding(start = 6.dp), style = MaterialTheme.typography.bodyMedium, color = color)
        }
    }
}

/**
 * Share the trip as a link (it opens in the web app, and in this one) and save the route as a
 * GPX file (web: RouteActions.tsx; its QR code and printout are the browser's: the phone shares).
 */
@Composable
private fun RouteActions(vm: AppViewModel, ui: UiState, mode: TravelMode, enabled: Boolean) {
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
    if (link != null && ui.activeTrack != null) {
        Text(
            stringResource(if (ui.from?.isMyLocation == true) R.string.shareTrackLocationHint else R.string.shareTrackHint),
            Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    FlowRow(Modifier.padding(horizontal = 8.dp)) {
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
        // A trip link carries the stops, but not a track's geometry.
        if (ui.activeTrack == null) PinRouteButton(vm.tripLink(forShortcut = true), ui.to, mode.icon, enabled = enabled)
    }
    if (failed) Text(resources.getString(R.string.exportFailed), Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.error)
}

/** Says what is missing where only some timetables are there. */
@Composable
internal fun TransitIncomplete(points: List<LngLat>, locale: Locale) {
    val (country, gap) = partialTransitCoverage(points) ?: return
    val text = when (gap) {
        TransitGap.NO_TRAINS -> R.string.transitNoTrains
        TransitGap.NO_TRAINS_OR_METROS -> R.string.transitNoTrainsOrMetros
        TransitGap.NO_TRAINS_OR_WARSAW_METRO -> R.string.transitNoTrainsOrWarsawMetro
        TransitGap.NO_CITIES -> R.string.transitNoCities
        TransitGap.SOME -> R.string.transitIncomplete
    }
    Text(
        stringResource(text, countryName(country, locale)),
        Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("transitIncomplete"),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}
