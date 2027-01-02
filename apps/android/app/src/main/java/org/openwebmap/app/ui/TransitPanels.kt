package org.openwebmap.app.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.focusable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.MutableFloatState
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlin.math.roundToInt
import org.openwebmap.app.core.api.SharedTrips
import org.openwebmap.app.core.api.SharingLoad
import org.openwebmap.app.core.api.PageStatus
import org.openwebmap.app.core.api.TransitPage
import org.openwebmap.app.core.api.TransitPlan
import org.openwebmap.app.core.api.TransitSearch
import org.openwebmap.app.core.api.SharingSummary
import org.openwebmap.app.core.api.sharingRoom
import org.openwebmap.app.core.api.sharingSummary
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.AlertDialog
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.Spacer
import org.openwebmap.app.core.api.ROUTER_CREDIT
import org.openwebmap.app.core.api.line
import org.openwebmap.app.core.api.sharingOf
import org.openwebmap.app.core.api.rentalKind
import org.openwebmap.app.core.api.RentalKind
import android.content.Intent
import androidx.core.net.toUri
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.core.graphics.toColorInt
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import org.openwebmap.app.OwmApp
import org.openwebmap.app.R
import org.openwebmap.app.core.api.DEPARTURES_REFRESH_MS
import org.openwebmap.app.core.api.Departure
import org.openwebmap.app.core.api.Fare
import org.openwebmap.app.core.api.Stranded
import org.openwebmap.app.core.api.deutschlandticketCovers
import org.openwebmap.app.core.api.preferredTrip
import org.openwebmap.app.core.api.frequencies
import org.openwebmap.app.core.api.itineraryFare
import org.openwebmap.app.core.api.IfMissed
import org.openwebmap.app.core.api.FailureKind
import org.openwebmap.app.core.api.LegKind
import org.openwebmap.app.core.api.LiveTrip
import org.openwebmap.app.core.api.SeatForecast
import org.openwebmap.app.core.api.SURE
import org.openwebmap.app.core.api.TransitItinerary
import org.openwebmap.app.core.api.TransitLeg
import org.openwebmap.app.core.api.TransitNotice
import org.openwebmap.app.core.api.TransitStop
import org.openwebmap.app.core.api.TripCall
import org.openwebmap.app.core.api.TripFailure
import org.openwebmap.app.core.api.TripStops
import org.openwebmap.app.core.api.VehicleKind
import org.openwebmap.app.core.api.failureOf
import org.openwebmap.app.core.api.isOtherTime
import org.openwebmap.app.core.geo.countryAt
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.text.formatDuration
import java.text.NumberFormat
import java.time.ZoneId
import java.util.Currency
import java.util.Locale

/** Texts from timetables (stop names, headsigns, alerts) are other people's: plain text, cut. */
internal fun String.forDisplay(max: Int = 120): String = if (length > max) take(max - 1).trimEnd() + "…" else this

internal val VehicleKind.icon: Int
    get() = when (this) {
        VehicleKind.TRAIN, VehicleKind.SUBWAY -> R.drawable.ic_train
        VehicleKind.TRAM -> R.drawable.ic_tram
        VehicleKind.BUS -> R.drawable.ic_bus
        VehicleKind.FERRY -> R.drawable.ic_ferry
        VehicleKind.PLANE -> R.drawable.ic_plane
        VehicleKind.CABLE -> R.drawable.ic_cable
    }

/** A "#rrggbb" of ours (checked when parsed) as a colour; grey for anything else. */
private fun colorOf(hex: String?): Color = runCatching { Color(hex!!.toColorInt()) }.getOrDefault(Color(0xFF475569))

/** The line as on the vehicle: its colour, its kind, its number. */
@Composable
internal fun LineBadge(vehicle: VehicleKind?, line: String?, color: String?, textColor: String?) {
    val text = colorOf(textColor ?: "#ffffff")
    Surface(color = colorOf(color), shape = LabelShape) {
        Row(Modifier.padding(horizontal = 6.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
            OwmIcon((vehicle ?: VehicleKind.TRAIN).icon, null, size = 14.dp, tint = text)
            if (!line.isNullOrEmpty()) {
                Text(line.forDisplay(12), Modifier.padding(start = 4.dp), color = text, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, maxLines = 1)
            }
        }
    }
}

@Composable
internal fun delayText(minutes: Int?): String? = minutes?.takeIf { it != 0 }?.let { if (it > 0) "+$it min" else "$it min" }

@Composable
private fun transfersText(n: Int): String = when (n) {
    0 -> stringResource(R.string.transfersNone)
    1 -> stringResource(R.string.transfersOne)
    else -> stringResource(R.string.transfersMany, n.toString())
}

private fun euros(cents: Int, locale: Locale): String =
    NumberFormat.getCurrencyInstance(locale).apply { currency = Currency.getInstance("EUR") }.format(cents / 100.0)

/** "≈ €11.60", "€4.00 (Berlin AB)", "Free", "Deutschlandticket" (fares.rs says how far each goes). */
@Composable
private fun fareText(fare: Fare, locale: Locale): String = when (fare) {
    Fare.Free -> stringResource(R.string.fareFree)
    Fare.Deutschlandticket -> stringResource(R.string.fareDeutschlandticket)
    is Fare.Estimate -> stringResource(R.string.fareEstimate, euros(fare.cents, locale))
    is Fare.Single -> stringResource(R.string.fareSingle, euros(fare.cents, locale), fare.ticket)
}

@Composable
private fun fareNote(fare: Fare): String = when (fare) {
    Fare.Free -> stringResource(R.string.fareFreeNote)
    Fare.Deutschlandticket -> stringResource(R.string.fareDeutschlandticketNote)
    is Fare.Estimate -> stringResource(R.string.fareEstimateNote)
    is Fare.Single -> stringResource(R.string.fareSingleNote, fare.ticket)
}

@Composable
internal fun RentalsPanel(vm: AppViewModel, ui: UiState) {
    val canRefresh = ui.routeServer != null && !ui.offline && ui.rentalLoad != Load.LOADING
    Column(Modifier.verticalScroll(rememberScrollState())) {
        PanelHeader(stringResource(R.string.directRentals), onBack = { vm.back() }) {
            if (canRefresh) IconButton(onClick = vm::showRentals) {
                OwmIcon(R.drawable.ic_refresh, stringResource(R.string.refreshRoute))
            }
        }
        when {
            ui.rentalLoad == Load.LOADING -> StatusRow(stringResource(R.string.routing), loading = true)
            ui.rentalLoad == Load.ERROR -> StatusRow(stringResource(R.string.routeError), onRetry = if (canRefresh) vm::showRentals else null)
            ui.rentals?.itineraries.isNullOrEmpty() -> StatusRow(stringResource(R.string.noDirectRentals))
            else -> {
                Text(
                    stringResource(R.string.rentalAvailability),
                    Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                TransitResults(vm, ui)
            }
        }
    }
}

/**
 * The connections found, with earlier and later ones a tap away. The second answer adds a list
 * below the first. [scroll]: of the panel they are in, for the way
 * from the line above the connections to that list and back. [actions]: below the first list, where
 * the later one doesn't push them away.
 */
@Composable
internal fun TransitResults(vm: AppViewModel, ui: UiState, scroll: PanelScroll? = null, actions: @Composable () -> Unit = {}) {
    val plan = ui.visiblePlan ?: return
    val strings = vm.strings
    val rentals = ui.panel == Panel.RENTALS
    val search = ui.transitSearch?.takeIf { !rentals }
    val sharing = search?.sharing
    val shared = search?.sharedResults?.takeIf { it.itineraries.isNotEmpty() }
    val title = stringResource(if (sharing?.rentalsFirst == true) R.string.moreWithoutRentals else R.string.useSharing)
    Column((scroll?.results ?: Modifier).testTag("transitResults")) {
        if (sharing != null) {
            val raise = LocalRaiseSheet.current
            val scope = rememberCoroutineScope()
            SharingLine(vm, search, sharing, title, scroll?.line ?: Modifier) {
                raise()
                // (scrolled up by hand meanwhile: there once more, and one Back)
                if (sharing.from != null) scope.launch { scroll?.toShared(animate = true) }
                else scroll?.let { vm.showShared(it.fromResults()) }
            }
        }
        // also next to a walk that is all there is: a bus may run later
        val pages = plan.itineraries.isNotEmpty() || plan.walk != null
        if (plan.noneInTime) StatusRow(stringResource(R.string.chancesNoneInTime))
        Connections(vm, ui, plan, "itinerary", pages, search?.page, vm::moreTransit)
        plan.walk?.let { walk ->
            Row(
                Modifier.fillMaxWidth().clickable(role = Role.Button) { vm.showItinerary(walk) }.padding(horizontal = 16.dp, vertical = 12.dp).testTag("transitWalk"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OwmIcon(R.drawable.ic_walk, null, size = 18.dp)
                Column(Modifier.padding(start = 8.dp)) {
                    Text(stringResource(R.string.walkOnly, formatDuration(walk.durationS, strings)))
                    WalkWarnings(walk)
                }
            }
        }
        actions()
        if (shared != null) {
            Text(
                title,
                Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp).testTag("sharingTitle")
                    .then(scroll?.heading ?: Modifier).semantics { heading() },
                style = MaterialTheme.typography.titleMedium,
            )
            Connections(vm, ui, shared, "shared", true, sharing?.page, vm::moreShared)
        }
        if (pages) TransitAttribution(
            sharing = plan.itineraries + shared?.itineraries.orEmpty(),
            timetable = !rentals,
        )
    }
}

/** One list. [tag]: what its cards are called in tests. */
@Composable
private fun Connections(vm: AppViewModel, ui: UiState, plan: TransitPlan, tag: String, pages: Boolean, page: TransitPage?, more: (Boolean) -> Unit) {
    if (pages) PageButton(tag, earlier = true, plan.earlierCursor, page, more)
    val every = remember(plan.itineraries) { frequencies(plan.itineraries) }
    val locale = Locale.forLanguageTag(vm.strings.locale)
    plan.groups.forEachIndexed { i, group ->
        val everyMin = group.singleOrNull()?.let { every[it.id] }
        ItineraryCard(vm, ui, group, "$tag-$i", everyMin, locale)
    }
    if (pages) PageButton(tag, earlier = false, plan.laterCursor, page, more)
}

@Composable
private fun PageButton(tag: String, earlier: Boolean, cursor: String?, page: TransitPage?, more: (Boolean) -> Unit) {
    val status = page?.takeIf { it.earlier == earlier }?.status
    if (cursor == null && status == null) return
    Row(Modifier.padding(start = 8.dp, end = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        if (cursor != null) {
            val button = if (earlier) "$tag-earlier" else "$tag-later"
            TextButton(onClick = { more(earlier) }, Modifier.testTag(button), enabled = page?.status != PageStatus.LOADING) {
                Text(stringResource(if (earlier) R.string.transitEarlier else R.string.transitLater))
            }
        }
        if (status == PageStatus.LOADING) {
            CircularProgressIndicator(Modifier.padding(start = 8.dp).size(18.dp), strokeWidth = 2.dp)
        } else if (status != null) {
            val message = when (status) {
                PageStatus.EMPTY -> R.string.transitPageEmpty
                PageStatus.BUSY -> R.string.transitBusy
                PageStatus.TOO_MANY -> R.string.tooManyRequests
                else -> R.string.transitPageError
            }
            Text(
                stringResource(message),
                Modifier.padding(start = 8.dp, top = 4.dp, bottom = 4.dp).semantics { liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.bodyMedium,
                color = if (status == PageStatus.EMPTY) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.error,
            )
        }
    }
}

/**
 * Above the connections: what there is in the second list. As high while the search runs as
 * after it, and it stays when there are none: nothing
 * under it moves while someone reads or taps (web: TransitPanel.tsx `SharingLine`).
 */
@Composable
private fun SharingLine(vm: AppViewModel, search: TransitSearch, sharing: SharedTrips, title: String, modifier: Modifier, open: () -> Unit) {
    val summary = remember(search) { search.sharingSummary() }
    // On a narrow phone the text can take two lines. The room for the longest ones is there from the
    // start, and stays the same for as long as the search does.
    val longest = remember(search.foundAt) { search.sharingRoom() }
    @Composable
    fun found(of: SharingSummary) = listOfNotNull(
        pluralStringResource(R.plurals.sharingTrips, of.trips, of.trips, formatDuration(of.shortestS, vm.strings)),
        if (of.soonerMin > 0) stringResource(R.string.sharingSooner, formatDuration(of.soonerMin * 60.0, vm.strings)) else null,
    ).joinToString(" · ")
    val others = listOf(R.string.sharingGone, R.string.sharingSearching, R.string.sharingUnknown, R.string.sharingNone).map { stringResource(it) }
    val (gone, searching, unknown, none) = others
    val page = sharing.page?.status
    val text = when {
        summary != null -> if (summary.trips > 0) found(summary) else gone
        sharing.load == SharingLoad.LOADING || page == PageStatus.LOADING -> searching
        sharing.load == SharingLoad.ERROR || (page != null && page != PageStatus.EMPTY) -> unknown
        else -> none
    }
    val rooms = others + longest.map { found(it) }
    val scheme = MaterialTheme.colorScheme
    Surface(
        modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
        shape = MaterialTheme.shapes.medium,
        color = if (summary != null) scheme.secondaryContainer else scheme.surface,
        border = BorderStroke(1.dp, if (summary != null) scheme.primary else scheme.outlineVariant),
    ) {
        Row(
            (if (summary != null) Modifier.clickable(role = Role.Button, onClick = open) else Modifier)
                .testTag("sharingLine").semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }
                .padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            val icon = if (sharing.rentalsFirst) R.drawable.ic_train else R.drawable.ic_bike
            OwmIcon(icon, null, size = 20.dp, tint = if (summary != null) scheme.primary else scheme.onSurfaceVariant)
            Column(Modifier.weight(1f)) {
                Text(title, fontWeight = FontWeight.SemiBold)
                Box {
                    for (room in rooms) Text(room, Modifier.alpha(0f).clearAndSetSemantics {}, style = MaterialTheme.typography.bodyMedium)
                    Text(text, color = scheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                }
            }
            // (its room is there from the start too)
            Box(Modifier.size(20.dp)) {
                if (summary != null) OwmIcon(R.drawable.ic_arrow_down, null, size = 20.dp, tint = scheme.primary)
            }
        }
    }
}

/** Offset from the results, since an open options card above them closes when a trip opens. */
internal class TransitListPosition {
    var offset: Int? = null
}

/** The scrolling of the panel with the connections, and where in it the line above them and the list with shared vehicles are. */
internal class PanelScroll(val state: ScrollState) {
    private var topPx = 0f
    private val resultsPx = mutableFloatStateOf(Float.NaN)
    private val headingPx = mutableFloatStateOf(Float.NaN)
    private val focus = FocusRequester()

    /** For the panel itself, before it scrolls. */
    val panel = Modifier.onGloballyPositioned { topPx = it.positionInRoot().y }

    /** Where something is in what scrolls. */
    private fun Modifier.at(px: MutableFloatState) = onGloballyPositioned { px.floatValue = it.positionInRoot().y - topPx + state.value }

    private suspend fun MutableFloatState.known() = snapshotFlow { floatValue }.first { !it.isNaN() }

    private var lineHeight = 0
    val results = Modifier.at(resultsPx)
    val line = Modifier.onSizeChanged { lineHeight = it.height }

    /** For the list's heading: a screen reader goes on from here. */
    val heading = Modifier.at(headingPx).focusRequester(focus).focusable()

    /** The line for shared trips, when present, is the first thing in the results. */
    fun fromResults() = state.value - resultsPx.floatValue.roundToInt()

    fun save(position: TransitListPosition) {
        if (!resultsPx.floatValue.isNaN()) position.offset = fromResults()
    }

    suspend fun restore(offset: Int) = state.scrollTo(resultsPx.known().roundToInt() + offset)

    /** The line where it was, or in the middle if the panel got too low for that (a turned phone). */
    suspend fun toLine(from: Int) {
        val at = resultsPx.known().roundToInt()
        val room = (state.viewportSize - lineHeight).coerceAtLeast(0)
        state.animateScrollTo((at - (if (-from > room) room / 2 else -from)).coerceAtLeast(0))
    }

    suspend fun toShared(animate: Boolean) {
        val at = headingPx.known().roundToInt()
        if (animate) state.animateScrollTo(at) else state.scrollTo(at)
        focus.requestFocus()
    }
}

/**
 * Follows [from] ([SharedTrips.from]): to the second list when it is set, also when
 * the panel comes back from one of its trips, and to where the panel was with Back.
 * Otherwise Back from a connection restores [position] once, when Directions reopens.
 */
@Composable
internal fun rememberPanelScroll(position: TransitListPosition?, from: Int?, listed: Boolean): PanelScroll {
    val state = rememberScrollState()
    val scroll = remember(state) { PanelScroll(state) }
    if (position != null) {
        DisposableEffect(position) {
            onDispose { scroll.save(position) }
        }
    }
    val raise = LocalRaiseSheet.current
    var before by remember { mutableStateOf(from) }
    var entered by remember { mutableStateOf(false) }
    LaunchedEffect(from) {
        val back = before
        val animate = entered
        before = from
        entered = true
        if (from != null) scroll.toShared(animate)
        else if (!animate) position?.offset?.let { scroll.restore(it) }
        // (not in the list of another search)
        else if (back != null && listed) {
            // (at the sheet's middle stop the line could be below its edge)
            raise()
            scroll.toLine(back)
        }
    }
    return scroll
}

/**
 * Whose timetables these are, as the server says: under every plan, connection and departure board.
 * And whose shared vehicles the connections in [sharing] use.
 */
@Composable
internal fun TransitAttribution(sharing: List<TransitItinerary> = emptyList(), timetable: Boolean = true) {
    val container = (LocalContext.current.applicationContext as OwmApp).container
    val credits by container.transit.credits.collectAsStateWithLifecycle()
    val publishers = credits.page?.let { page ->
        licensed(
            stringResource(R.string.timetablePublishers),
            "${container.settings.serverUrl.trimEnd('/')}$page?lang=${container.strings.language}",
        )
    }
    val text = buildAnnotatedString {
        if (timetable) {
            append(stringResource(R.string.timetableData) + " ")
            if (credits.timetables.isNotEmpty()) append(licensed(credits.timetables.line() + " · "))
            if (publishers != null) {
                append(publishers)
                append(" · ")
            }
            append(licensed(listOf(ROUTER_CREDIT).line()))
            if (credits.realtime.isNotEmpty()) append(licensed("\n${stringResource(R.string.realtimeData)} ${credits.realtime.line()}"))
        }
        val vehicles = credits.sharingOf(sharing)
        if (vehicles.isNotEmpty()) {
            if (timetable) append("\n")
            append(licensed("${stringResource(R.string.sharingData)} ${vehicles.line()}"))
        }
    }
    Text(
        text,
        Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag("transitAttribution"),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun ItineraryCard(
    vm: AppViewModel,
    ui: UiState,
    group: List<TransitItinerary>,
    tag: String,
    everyMin: Int?,
    locale: Locale,
) {
    val found = group.preferredTrip(ui.arrivalDeadline)
    val itinerary = ui.transitSearch?.live(found)?.trip ?: found
    // Keep the whole minute shown for the start of the walk, including any live delay.
    // The passenger may already be travelling. Only retire the recommendation.
    val past = itinerary.recommended && vm.isPast(ui, itinerary)
    fun duration(seconds: Double) = formatDuration(seconds, vm.strings)
    val context = LocalContext.current
    val first = itinerary.legs.firstOrNull { it.kind == LegKind.TRANSIT }
    val fare = remember(itinerary) { itineraryFare(itinerary) }
    Surface(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(tag).clickable(role = Role.Button) { vm.showItinerary(found) },
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainer,
    ) {
        Column(Modifier.padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    clockSpan(context, itinerary),
                    Modifier.weight(1f),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    textDecoration = if (itinerary.cancelled) TextDecoration.LineThrough else null,
                )
                if (itinerary.recommended && !past) {
                    Text(
                        stringResource(R.string.recommendedConnection),
                        Modifier.padding(horizontal = 8.dp).testTag("$tag-recommended"),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
                Text(duration(itinerary.durationS), color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            // all legs, wrapping onto a next line (sideways scrolling inside a card that is
            // tapped hid the last ones); an arrow stays with the leg it leads to
            LegChips(itinerary, Modifier.padding(top = 6.dp))
            WalkWarnings(itinerary)
            val notes = buildList {
                if (itinerary.cancelled) add(stringResource(R.string.cancelled))
                if (first != null) add(transfersText(itinerary.transfers))
                else itinerary.legs.firstOrNull { it.kind == LegKind.RENTAL }?.let { leg ->
                    add(rentalLabel(leg))
                    leg.distanceM?.let { add(displayDistance(it, locale)) }
                    leg.rentalStation?.let { add(it.forDisplay(60)) }
                }
                fare?.let { add(fareText(it, locale)) }
                everyMin?.let { add(stringResource(R.string.everyMin, it.toString())) }
                first?.let { leg ->
                    add(leg.from.name.forDisplay(40))
                    leg.from.track?.let { add(platformText(leg.vehicle, it, leg.from.trackChanged)) }
                }
            }
            Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    notes.joinToString(" · "),
                    Modifier.weight(1f, fill = false),
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (itinerary.cancelled) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                delayText(first?.departureDelayMin)?.let {
                    Text(it, Modifier.padding(start = 8.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
                }
                if (itinerary.realTime && first?.departureDelayMin == 0) {
                    Text(stringResource(R.string.liveTimes), Modifier.padding(start = 8.dp), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                }
            }
            BookingNote(itinerary.legs)
            Arrival(itinerary)
            RiskyChange(itinerary, ::duration)
            // (a ride's own are with it: here only what may keep one from boarding or getting off)
            NoticeLine(itinerary.legs.flatMap { it.from.notices + it.to.notices }, Modifier.padding(top = 6.dp))
            if (group.size > 1) {
                HorizontalDivider(Modifier.padding(top = 8.dp))
                DeparturePicker(vm, ui, group, found)
            }
        }
    }
    if (past) {
        Text(
            stringResource(R.string.tripStartPast),
            Modifier.padding(horizontal = 16.dp).semantics { liveRegion = LiveRegionMode.Polite },
            style = MaterialTheme.typography.bodyMedium,
        )
        TextButton(onClick = { vm.loadRoutes(keepShown = true, refreshLocation = true) }, Modifier.padding(start = 8.dp)) {
            Text(stringResource(R.string.tripSearchAgain))
        }
    }
}

/** That a bus only comes for who has booked it. */
@Composable
internal fun BookingNote(legs: List<TransitLeg>) {
    val booking = when {
        legs.any { it.mode == "ODM" || it.mode == "FLEX" } -> R.string.onCallBooking
        legs.any { it.possibleOnCall } -> R.string.checkBooking
        else -> return
    }
    Text(
        stringResource(booking),
        Modifier.padding(top = 6.dp),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.tertiary,
    )
}

/** Say which end of the trip is affected, or just describe the walk when it is the whole trip. */
@Composable
private fun WalkWarnings(itinerary: TransitItinerary, modifier: Modifier = Modifier) {
    itinerary.legs.forEachIndexed { index, leg ->
        if (!leg.steps && !leg.stepsUnchecked) return@forEachIndexed
        val warning = when {
            itinerary.legs.size == 1 -> if (leg.steps) R.string.walkHasSteps else R.string.walkStepsUnchecked
            index == 0 -> if (leg.steps) R.string.stepsToFirstStop else R.string.uncheckedToFirstStop
            else -> if (leg.steps) R.string.stepsFromLastStop else R.string.uncheckedFromLastStop
        }
        Row(modifier.padding(top = 6.dp), verticalAlignment = Alignment.Top) {
            OwmIcon(R.drawable.ic_warning, null, size = 16.dp, tint = MaterialTheme.colorScheme.error)
            Text(stringResource(warning), Modifier.padding(start = 6.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
        }
    }
}

/** Whether its start has passed, for who wants to leave now: then it is no recommendation any more. */
@Composable
private fun AppViewModel.isPast(ui: UiState, trip: TransitItinerary) =
    ui.tripTime == null && ui.panel != Panel.RENTALS && trip.start < currentMinute()

/** Times here are for boarding, not for starting the walk. Keep the selected trip in view
 * when switching again, even after paging through several hours of connections. */
@Composable
private fun DeparturePicker(vm: AppViewModel, ui: UiState, group: List<TransitItinerary>, selected: TransitItinerary) {
    val context = LocalContext.current
    var open by remember(group, selected) { mutableStateOf(false) }
    val departures = remember(group) {
        group.map { trip -> trip to trip.legs.single { it.kind == LegKind.TRANSIT } }.sortedBy { it.second.start }
    }
    val index = departures.indexOfFirst { it.first == selected }
    val ride = departures[index].second
    val arriveBy = ui.arrivalDeadline?.takeIf { selected.end <= it }
    val options = if (arriveBy != null) departures.take(index + 1).filter { it.first.end <= arriveBy } else departures.drop(index)
    val preview = (if (arriveBy != null) options.takeLast(3) else options.take(3)).map { it.second }
    Column(Modifier.fillMaxWidth().testTag("journeyDepartures").clickable(role = Role.Button) { open = true }.padding(vertical = 8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("${stringResource(R.string.departures)} (${group.size})", Modifier.weight(1f), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
            OwmIcon(R.drawable.ic_chevron_right, null, size = 18.dp, tint = MaterialTheme.colorScheme.primary)
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.padding(top = 4.dp)) {
            for (leg in preview) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    LineBadge(leg.vehicle, leg.line, leg.color, leg.textColor)
                    Text(clockSpan(context, leg.start, zoneAt(leg.from.lngLat), now = selected.start), style = MaterialTheme.typography.bodyMedium)
                }
            }
            for ((_, leg) in options.distinctBy { it.second.line }) {
                if (preview.none { it.line == leg.line }) LineBadge(leg.vehicle, leg.line, leg.color, leg.textColor)
            }
        }
    }
    if (!open) return
    AlertDialog(
        onDismissRequest = { open = false },
        title = {
            Text("${ride.from.name.forDisplay(50)} → ${ride.to.name.forDisplay(50)}", style = MaterialTheme.typography.titleMedium)
        },
        text = {
            LazyColumn(state = rememberLazyListState(index)) {
                itemsIndexed(departures) { i, (trip, leg) ->
                    val current = i == index
                    Surface(color = if (current) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent) {
                        Column(
                            Modifier.fillMaxWidth().testTag("journeyDeparture-$i").selectable(current, role = Role.RadioButton) {
                                open = false
                                vm.showItinerary(trip)
                            }.padding(8.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            FlowRow(itemVerticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                LineBadge(leg.vehicle, leg.line, leg.color, leg.textColor)
                                Text(clockSpan(context, leg.start, zoneAt(leg.from.lngLat)), fontWeight = FontWeight.SemiBold)
                                delayText(leg.departureDelayMin)?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                                if (leg.realTime && leg.departureDelayMin == 0) Text(stringResource(R.string.liveTimes), color = MaterialTheme.colorScheme.primary)
                            }
                            leg.headsign?.let { Text(stringResource(R.string.towards, it.forDisplay(60))) }
                            leg.from.track?.let {
                                Text(platformText(leg.vehicle, it, leg.from.trackChanged), color = if (leg.from.trackChanged) MaterialTheme.colorScheme.error else Color.Unspecified)
                            }
                            Text(stringResource(R.string.journeyTimes, clockSpan(context, trip)), style = MaterialTheme.typography.bodySmall)
                            if (trip.recommended && !vm.isPast(ui, trip)) {
                                Text(stringResource(R.string.recommendedConnection), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                            }
                            Arrival(trip)
                        }
                    }
                    HorizontalDivider()
                }
            }
        },
        confirmButton = { TextButton(onClick = { open = false }) { Text(stringResource(R.string.close)) } },
    )
}

/** A connection's legs in a row: the lines' badges, the walks' minutes (also an Outing's ways there and back). */
@Composable
internal fun LegChips(itinerary: TransitItinerary, modifier: Modifier = Modifier) {
    FlowRow(
        modifier,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        itinerary.legs.forEachIndexed { i, leg ->
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                if (i > 0) OwmIcon(R.drawable.ic_chevron_right, null, size = 14.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                if (leg.kind == LegKind.TRANSIT) {
                    LineBadge(leg.vehicle, leg.line, leg.color, leg.textColor)
                } else {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        OwmIcon(streetLegIcon(leg), null, size = 16.dp)
                        Text("${Math.round(leg.durationS / 60)}", Modifier.padding(start = 2.dp), style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
        }
    }
}

/** One connection, leg by leg: where to get on, which platform, where to get off. */
@Composable
internal fun TransitTripPanel(vm: AppViewModel, found: TransitItinerary, ui: UiState, regionalOnly: Boolean) {
    val live = ui.transitSearch?.live(found) ?: LiveTrip(found, vm.now())
    val itinerary = live.trip
    var attempt by remember { mutableIntStateOf(0) }
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(found, owner, attempt) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) { vm.followTrip(found) }
    }
    val failure = remember(itinerary) { failureOf(itinerary) }
    val context = LocalContext.current
    val strings = vm.strings
    val locale = Locale.forLanguageTag(strings.locale)
    Column(Modifier.verticalScroll(rememberScrollState()).testTag("transitTripPanel")) {
        PanelHeader(clockSpan(context, itinerary), onBack = { vm.back() })
        Text(
            listOfNotNull(
                formatDuration(itinerary.durationS, strings),
                transfersText(itinerary.transfers).takeIf { itinerary.legs.any { it.kind == LegKind.TRANSIT } },
                stringResource(R.string.cancelled).takeIf { itinerary.cancelled },
            ).joinToString(" · "),
            Modifier.padding(horizontal = 16.dp),
            color = if (itinerary.cancelled) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
        )
        WalkWarnings(itinerary, Modifier.padding(horizontal = 16.dp))
        LiveStatus(
            found, live,
            onSearch = {
                vm.back()
                vm.loadRoutes(keepShown = true, refreshLocation = true)
            },
            onRetry = {
                vm.retryTrip(found)
                attempt++
            },
        )
        LocalTimesNote(
            itinerary.legs.filter { it.kind == LegKind.TRANSIT }
                .flatMap { listOf(it.start to zoneAt(it.from.lngLat), it.end to zoneAt(it.to.lngLat)) },
        )
        vm.followable(itinerary)?.let { follow ->
            Button(onClick = follow, Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag("followTrip")) { Text(stringResource(R.string.followStart)) }
        }
        ArrivalNote(itinerary)
        val fare = remember(itinerary) { itineraryFare(itinerary) }
        fare?.let {
            Text(
                "${fareText(it, locale)} · ${fareNote(it)}",
                Modifier.padding(start = 16.dp, end = 16.dp, top = 4.dp).testTag("transitFare"),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        val group = (ui.transit?.groups.orEmpty() + ui.transitSearch?.sharedResults?.groups.orEmpty()).find { found in it }
        if (group != null && group.size > 1) {
            Box(Modifier.padding(horizontal = 16.dp)) { DeparturePicker(vm, ui, group, found) }
        }
        val localTicket = regionalOnly && deutschlandticketCovers(fare)
        TripLegs(vm, itinerary, found, failure, localTicket)
        HorizontalDivider(Modifier.padding(top = 12.dp))
        itinerary.legs.firstOrNull()?.let { first ->
            val notices = itinerary.legs.flatMap { it.notices + it.from.notices + it.to.notices }
            GeneralNotices(notices, zoneAt(first.from.lngLat), Modifier.padding(horizontal = 16.dp))
        }
        val shared = itinerary.legs.any { it.kind == LegKind.RENTAL }
        TransitAttribution(sharing = listOf(itinerary), timetable = !shared || itinerary.legs.any { it.kind == LegKind.TRANSIT })
        Spacer(Modifier.height(8.dp))
    }
}

/** Leg by leg, with what to do when a change fails. [found]: the trip as the search found it. */
@Composable
internal fun TripLegs(vm: AppViewModel, itinerary: TransitItinerary, found: TransitItinerary, failure: TripFailure?, localTicket: Boolean) {
    val strings = vm.strings
    val duration = { s: Double -> formatDuration(s, strings) }
    itinerary.legs.forEachIndexed { i, leg ->
        HorizontalDivider(Modifier.padding(top = 12.dp))
        val fails = failure?.takeIf { it.index == i }
        if (fails?.why == FailureKind.MISSED) {
            Text(
                stringResource(R.string.tripNoTimeToChange),
                Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp).testTag("noTimeToChange"),
                color = MaterialTheme.colorScheme.error,
                fontWeight = FontWeight.SemiBold,
            )
        }
        IfMissedRow(itinerary, leg, i, localTicket, fails, duration)
        if (leg.kind == LegKind.TRANSIT) RideLeg(leg, found.legs.getOrElse(i) { leg }, i) else StreetLeg(leg, duration, Locale.forLanguageTag(strings.locale))
    }
}

/** A trip's rides, a line each: when, which, from where to where. */
@Composable
internal fun TripRides(trip: TransitItinerary, now: Long, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    trip.legs.filter { it.kind == LegKind.TRANSIT }.forEach { ride ->
        Row(modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(clockSpan(context, ride.start, zoneAt(ride.from.lngLat), now = now), style = MaterialTheme.typography.bodyMedium)
            LineBadge(ride.vehicle, ride.line, ride.color, ride.textColor)
            Text(
                listOfNotNull(
                    ride.from.name.forDisplay(40),
                    ride.from.track?.let { platformText(ride.vehicle, it, ride.from.trackChanged) },
                ).joinToString(" · ") + " → ${ride.to.name.forDisplay(40)} ${dayTime(context, ride.end, zoneAt(ride.to.lngLat), now = ride.start)}",
                Modifier.weight(1f),
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

/** A walk, a ride on one's own bike, a drive (park and ride), or a shared bike, scooter or car. */
private fun streetLegIcon(leg: TransitLeg): Int = when {
    leg.kind == LegKind.WALK -> R.drawable.ic_walk
    leg.kind == LegKind.CAR -> R.drawable.ic_car
    leg.kind == LegKind.RENTAL -> when (rentalKind(leg.rentalFormFactor)) {
        RentalKind.CAR -> R.drawable.ic_car
        RentalKind.SCOOTER -> R.drawable.ic_scooter
        RentalKind.BIKE -> R.drawable.ic_bike
    }
    else -> R.drawable.ic_bike
}

@Composable
private fun rentalLabel(leg: TransitLeg): String {
    val label = when (rentalKind(leg.rentalFormFactor)) {
        RentalKind.CAR -> R.string.rentCar
        RentalKind.SCOOTER -> R.string.rentScooter
        RentalKind.BIKE -> if (leg.rentalElectric) R.string.rentElectricBike else R.string.rentBike
    }
    return stringResource(label, leg.rentalSystem.orEmpty().forDisplay(50))
}

@Composable
private fun StreetLeg(leg: TransitLeg, duration: (Double) -> String, locale: Locale) {
    val context = LocalContext.current
    Row(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        OwmIcon(streetLegIcon(leg), null, size = 20.dp)
        Column(Modifier.padding(start = 12.dp)) {
            if (leg.kind == LegKind.RENTAL) {
                // "Ride a nextbike bike · Neumarkt", and the operator's page (web: RentalLegView)
                Text(listOfNotNull(rentalLabel(leg), leg.rentalStation?.forDisplay()).joinToString(" · "), Modifier.testTag("rentalLeg"))
            }
            Text(
                listOfNotNull(
                    when (leg.kind) {
                        LegKind.RENTAL -> duration(leg.durationS)
                        // park and ride: "Drive 6 min to P+R Mechernich"
                        LegKind.CAR -> stringResource(R.string.driveTo, duration(leg.durationS), leg.to.name)
                        LegKind.WALK -> stringResource(R.string.walkFor, duration(leg.durationS))
                        else -> stringResource(R.string.rideLeg, duration(leg.durationS))
                    },
                    leg.distanceM?.let { displayDistance(it, locale) },
                ).joinToString(" · "),
            )
            leg.rentalUrl?.let { url ->
                TextButton(onClick = { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri())) } }, contentPadding = PaddingValues(0.dp)) {
                    Text(stringResource(R.string.rentOpen))
                }
            }
            leg.nearbyExit?.let {
                Text(
                    stringResource(R.string.nearbyStationExit, it.forDisplay(180)),
                    Modifier.padding(top = 2.dp),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            // where it leads; not MOTIS' names of the trip's ends ("START", "END")
            leg.to.name.takeUnless { it == "START" || it == "END" }?.let {
                Text(it.forDisplay(60), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            // asked for step-free, and this walk is not (or nobody could tell)
            val warning = when {
                leg.steps -> R.string.walkHasSteps
                leg.stepsUnchecked -> R.string.walkStepsUnchecked
                else -> null
            }
            warning?.let {
                Text(
                    stringResource(it),
                    Modifier.padding(top = 2.dp).testTag("walkSteps"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error,
                )
            }
        }
    }
}

/** A time near the trip's arrival, on the clock there. */
@Composable
private fun TransitItinerary.atArrival(at: Long): String =
    clockSpan(LocalContext.current, at, zoneAt(legs.last().to.lngLat), now = end)

/** How sure the arrival is, in one line of the list: the time to rely on, or the chance to be in time. */
@Composable
private fun Arrival(itinerary: TransitItinerary) {
    val chances = itinerary.chances
    if (chances == null && itinerary.chancesAsked == null) return
    val inTime = chances?.inTime
    val sure = chances?.sure
    val text = when {
        chances == null -> stringResource(R.string.chancesAsked)
        // (a percentage only from delays that were measured)
        chances.guessed && inTime != null -> stringResource(if (inTime >= SURE) R.string.chancesGuessInTime else R.string.chancesGuessLate)
        chances.guessed -> sure?.let { stringResource(R.string.chancesGuess, itinerary.atArrival(it)) } ?: stringResource(R.string.chancesGuessOpen)
        // (nothing is ever 100 % sure)
        inTime != null -> stringResource(R.string.chancesInTime, (inTime * 100).roundToInt().coerceAtMost(99).toString())
        sure != null -> stringResource(R.string.chancesSure, itinerary.atArrival(sure))
        else -> stringResource(R.string.chancesUnsure, itinerary.atArrival(chances.likely))
    }
    val color = when {
        chances == null -> MaterialTheme.colorScheme.onSurfaceVariant
        inTime != null && inTime < SURE -> MaterialTheme.colorScheme.tertiary
        else -> MaterialTheme.colorScheme.onSurface
    }
    Text(
        text,
        Modifier.padding(top = 6.dp).testTag("arrivalChances"),
        style = MaterialTheme.typography.bodyMedium,
        color = color,
    )
}

/** The same in the opened trip, in full. */
@Composable
private fun ArrivalNote(itinerary: TransitItinerary) {
    val chances = itinerary.chances ?: return
    val likely = itinerary.atArrival(chances.likely)
    val note = when {
        chances.guessed -> stringResource(R.string.chancesGuessNote)
        chances.sure != null -> stringResource(R.string.chancesNote, likely, itinerary.atArrival(chances.sure))
        else -> stringResource(R.string.chancesUnsure, likely)
    }
    Text(
        note,
        Modifier.padding(start = 16.dp, end = 16.dp, top = 4.dp).testTag("arrivalNote"),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

/** Seconds a trip arrives later when it goes on by another one (null: there is none). */
private fun TransitItinerary.laterS(missed: IfMissed): Double? = missed.trip?.let { (it.end - end) / 1000.0 }

/** The change that costs most when it fails, if that is likely enough to say so in the list. */
@Composable
private fun RiskyChange(itinerary: TransitItinerary, duration: (Double) -> String) {
    // (that a ride is cancelled is said by the card already)
    failureOf(itinerary)?.takeIf { it.why != FailureKind.CANCELLED }?.let {
        Row(Modifier.padding(top = 6.dp).testTag("tripFails"), verticalAlignment = Alignment.Top) {
            OwmIcon(R.drawable.ic_warning, null, size = 16.dp, tint = MaterialTheme.colorScheme.error)
            Text(failureText(it), Modifier.padding(start = 6.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
        }
        return
    }
    val rides = itinerary.legs.filter { it.kind == LegKind.TRANSIT }
    val (before, ride) = rides.zipWithNext().filter { (_, ride) -> ride.ifMissed?.risky == true }
        .maxByOrNull { (_, ride) -> ride.ifMissed?.let(itinerary::laterS) ?: Double.MAX_VALUE } ?: return
    val stop = ride.from.name.forDisplay(40)
    val change = duration((ride.start - before.end) / 1000.0)
    val later = ride.ifMissed?.let(itinerary::laterS)
    Row(Modifier.padding(top = 6.dp).testTag("riskyChange"), verticalAlignment = Alignment.Top) {
        OwmIcon(R.drawable.ic_warning, null, size = 16.dp, tint = MaterialTheme.colorScheme.tertiary)
        Text(
            if (later != null) stringResource(R.string.riskyChange, stop, change, duration(later))
            else stringResource(R.string.riskyLastChange, stop, change),
            Modifier.padding(start = 6.dp),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.tertiary,
        )
    }
}

/** Before a ride one changes to: how to go on if it is missed, its trains a tap away. `failure`: this ride can't be taken any more. */
@Composable
private fun IfMissedRow(itinerary: TransitItinerary, leg: TransitLeg, index: Int, localTicket: Boolean, failure: TripFailure?, duration: (Double) -> String) {
    val missed = leg.ifMissed ?: return
    val trip = missed.trip
    // the way on can't be reached any more either
    if (failure != null && trip != null && failure.wayOn == null) return
    val context = LocalContext.current
    var open by remember(failure != null) { mutableStateOf(failure != null) }
    val line = leg.shownName
    val warns = missed.risky || failure != null
    val later = itinerary.laterS(missed) ?: 0.0
    val arrival = trip?.let { clockSpan(context, it.end, zoneAt(it.legs.last().to.lngLat), now = itinerary.end) }.orEmpty()
    val color = if (warns) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurfaceVariant
    Column(
        Modifier.fillMaxWidth().testTag("ifMissed-$index").clickable(enabled = trip != null, role = Role.Button) { open = !open }
            .padding(start = 16.dp, end = 16.dp, top = 12.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OwmIcon(if (warns) R.drawable.ic_warning else R.drawable.ic_clock, null, size = 18.dp, tint = color)
            Text(
                when {
                    trip == null -> stringResource(R.string.ifMissedNone, line)
                    later >= 60 -> stringResource(R.string.ifMissedLater, line, arrival, duration(later))
                    else -> stringResource(R.string.ifMissedOnTime, line, arrival)
                },
                Modifier.weight(1f).padding(horizontal = 8.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = color,
            )
            if (trip != null) OwmIcon(R.drawable.ic_chevron_right, null, size = 18.dp, tint = color)
        }
        // (what a ticket allows then is said once a trip)
        val first = itinerary.legs.indexOfFirst { it.ifMissed?.stranded != null } == index
        listOfNotNull(
            R.string.ifMissedMidnight.takeIf { trip != null && missed.stranded == Stranded.MIDNIGHT },
            R.string.ifMissedLongDistance.takeIf { first && localTicket },
        ).forEach { hint ->
            Text(
                stringResource(hint),
                Modifier.padding(start = 26.dp, top = 4.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (open && trip != null) TripRides(trip, now = itinerary.end, Modifier.padding(start = 26.dp))
    }
}

/** `found`: the ride as the search found it, to mark what is different now. */
@Composable
private fun RideLeg(leg: TransitLeg, found: TransitLeg, index: Int) {
    var open by remember(found) { mutableStateOf(false) }
    Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp).testTag("rideLeg-$index")) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            LineBadge(leg.vehicle, leg.line, leg.color, leg.textColor)
            leg.headsign?.let { Text(stringResource(R.string.towards, it.forDisplay(60)), Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis) }
        }
        if (leg.stayOn) Text(stringResource(R.string.stayOn), Modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary)
        if (leg.cancelled) Text(stringResource(R.string.cancelled), Modifier.padding(top = 4.dp), color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.SemiBold)
        StopLine(leg.start, leg.from, leg.departureDelayMin, strong = true, vehicle = leg.vehicle, foundAt = found.start, foundTrack = found.from.track)
        OwnNotices(leg.from.notices, leg.from)
        leg.secondClassDepartureForecast?.let { forecast ->
            val label = when (forecast) {
                SeatForecast.MANY_SEATS -> R.string.transitManySeats
                SeatForecast.FEW_SEATS -> R.string.transitFewSeats
                SeatForecast.STANDING_ONLY -> R.string.transitStandingOnly
            }
            Text(
                stringResource(label),
                Modifier.padding(start = StopNameInset, top = 4.dp).testTag("seatForecast-$index"),
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        OwnNotices(leg.notices, leg.from)
        if (leg.intermediateStops.isNotEmpty()) {
            Text(
                if (leg.intermediateStops.size == 1) stringResource(R.string.stopsBetweenOne)
                else stringResource(R.string.stopsBetween, leg.intermediateStops.size.toString()),
                Modifier.padding(start = StopNameInset).clickable(role = Role.Button) { open = !open }.padding(vertical = 6.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.primary,
            )
            if (open) leg.intermediateStops.forEach { stop -> StopLine(stop.time, stop, null, strong = false, vehicle = leg.vehicle) }
        }
        StopLine(leg.end, leg.to, leg.arrivalDelayMin, strong = true, vehicle = leg.vehicle, foundAt = found.end, foundTrack = found.to.track)
        OwnNotices(leg.to.notices, leg.to)
    }
}

// A 12-hour clock can fill the full 64 dp. Keep a gap before the stop and align its notes.
private val StopNameInset = 72.dp

/** What is only about this ride or stop: general notices are said once, below the trip. */
@Composable
private fun OwnNotices(notices: List<TransitNotice>, stop: TransitStop) {
    notices.filter { !it.general }.forEach { Notice(it, zoneAt(stop.lngLat), Modifier.padding(start = StopNameInset)) }
}

/** A time, the stop, its platform. Marked where they are different from what the search found. */
@Composable
private fun StopLine(
    time: Long?, stop: TransitStop, delayMin: Int?, strong: Boolean, vehicle: VehicleKind? = null,
    foundAt: Long? = time, foundTrack: String? = stop.track,
) {
    val context = LocalContext.current
    val colors = MaterialTheme.colorScheme
    val otherTime = time != null && foundAt != null && isOtherTime(time, foundAt)
    fun mark(changed: Boolean) = if (changed) Modifier.background(colors.tertiaryContainer, LabelShape).padding(horizontal = 3.dp) else Modifier
    Row(Modifier.padding(top = 4.dp), verticalAlignment = Alignment.Top) {
        Column(Modifier.width(StopNameInset).padding(end = 8.dp)) {
            Text(
                time?.let { clockTime(context, it, zoneAt(stop.lngLat)) } ?: "", mark(otherTime),
                color = if (otherTime) colors.onTertiaryContainer else Color.Unspecified,
                fontWeight = if (strong) FontWeight.SemiBold else null, style = MaterialTheme.typography.bodyMedium,
            )
            delayText(delayMin)?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.error) }
        }
        Column(Modifier.weight(1f)) {
            Text(
                stop.name.forDisplay(60),
                fontWeight = if (strong) FontWeight.SemiBold else null,
                style = MaterialTheme.typography.bodyMedium,
                textDecoration = if (stop.cancelled) TextDecoration.LineThrough else null,
            )
            stop.track?.let {
                Text(
                    platformText(vehicle, it, stop.trackChanged),
                    mark(it != foundTrack),
                    style = MaterialTheme.typography.labelMedium,
                    color = if (it != foundTrack) colors.onTertiaryContainer else if (stop.trackChanged) colors.error else colors.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
internal fun TripStopsDialog(vm: AppViewModel, departure: Departure, zone: ZoneId, server: String, onClose: () -> Unit) {
    var stops by remember { mutableStateOf<TripStops?>(null) }
    var failed by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(departure, server, owner, attempt) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                val latest = vm.tripStops(departure, server)
                if (latest != null) stops = latest
                failed = latest == null
                delay(DEPARTURES_REFRESH_MS)
            }
        }
    }
    Dialog(onDismissRequest = onClose) {
        Surface(shape = MaterialTheme.shapes.extraLarge) {
            Column {
                Row(Modifier.padding(start = 16.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    LineBadge(departure.vehicle, departure.line, departure.color, departure.textColor)
                    Text(
                        departure.direction(), Modifier.weight(1f).padding(start = 8.dp),
                        style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis,
                    )
                    IconButton(onClick = onClose, modifier = Modifier.testTag("closeTripStops")) {
                        OwmIcon(R.drawable.ic_close, stringResource(R.string.close))
                    }
                }
                HorizontalDivider()
                val trip = stops
                when {
                    trip != null -> {
                        if (failed) {
                            Text(stringResource(R.string.departuresStale), Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.error)
                        }
                        TripStopList(trip, departure, zone)
                    }
                    failed -> Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
                        departure.notices.forEach { Notice(it, zone) }
                        Text(stringResource(R.string.tripStopsUnavailable))
                        TextButton(onClick = { failed = false; attempt++ }) { Text(stringResource(R.string.tryAgain)) }
                    }
                    else -> Text(stringResource(R.string.loading), Modifier.padding(16.dp))
                }
            }
        }
    }
}

@Composable
private fun TripStopList(trip: TripStops, departure: Departure, zone: ZoneId) {
    // A timetable can stop at the first station across the border. The headsign
    // alone can't tell us whether this particular list is complete.
    val internationalTrain = remember(trip, departure.vehicle) {
        departure.vehicle == VehicleKind.TRAIN && trip.calls.mapNotNull { countryAt(it.stop.lngLat) }.toSet().size > 1
    }
    // of an arrival the stops before this one are what is left of the trip
    var earlier by remember { mutableStateOf(departure.arrival) }
    LazyColumn(Modifier.testTag("tripStops")) {
        items(departure.notices.size) { Notice(departure.notices[it], zone, Modifier.padding(horizontal = 16.dp)) }
        item { LocalTimesNote(trip.calls.mapNotNull { call -> (call.departure.scheduled ?: call.arrival.scheduled)?.let { it to zoneAt(call.stop.lngLat) } }) }
        if (trip.boarding > 0) {
            item {
                TextButton(onClick = { earlier = !earlier }, modifier = Modifier.fillMaxWidth().testTag("previousStops")) {
                    Text(stringResource(if (earlier) R.string.hidePreviousStops else R.string.showPreviousStops))
                }
            }
        }
        val first = if (earlier) 0 else trip.boarding
        items(trip.calls.size - first) { offset ->
            val index = first + offset
            TripStopRow(trip.calls[index], stringResource(if (departure.arrival) R.string.arrivalStop else R.string.boardingStop).takeIf { index == trip.boarding }, departure.vehicle)
        }
        if (internationalTrain) {
            item {
                Text(
                    stringResource(R.string.internationalTrainStops),
                    Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
        item { TransitAttribution() }
    }
}

/** `here`: what the stop whose board it is is called. */
@Composable
private fun TripStopRow(call: TripCall, here: String?, vehicle: VehicleKind) {
    val stop = call.stop
    val zone = zoneAt(stop.lngLat)
    val colors = MaterialTheme.colorScheme
    Surface(color = if (here != null) colors.primaryContainer else colors.surface) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp)) {
            if (here != null) Text(here, style = MaterialTheme.typography.labelMedium)
            Text(stop.name.forDisplay(80), fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyLarge)
            if (stop.cancelled) {
                Text(stringResource(R.string.cancelled), color = colors.error)
            } else {
                stop.track?.let {
                    Text(platformText(vehicle, it, stop.trackChanged), style = MaterialTheme.typography.labelMedium, color = if (stop.trackChanged) colors.error else Color.Unspecified)
                }
                val arr = call.arrival
                val dep = call.departure
                TripTimes(stringResource(R.string.actualTime), arr.updated.takeIf { arr.observed }, dep.updated.takeIf { dep.observed }, zone)
                TripTimes(stringResource(R.string.estimatedTime), arr.updated.takeUnless { arr.observed }, dep.updated.takeUnless { dep.observed }, zone)
            }
            TripTimes(stringResource(R.string.scheduled), call.arrival.scheduled, call.departure.scheduled, zone)
        }
    }
}

@Composable
private fun TripTimes(label: String, arrival: Long?, departure: Long?, zone: ZoneId) {
    if (arrival == null && departure == null) return
    val context = LocalContext.current
    val times = listOfNotNull(
        arrival?.let { stringResource(R.string.tripArrival, clockTime(context, it, zone)) },
        departure?.let { stringResource(R.string.tripDeparture, clockTime(context, it, zone)) },
    )
    Text("$label · ${times.joinToString(" · ")}", style = MaterialTheme.typography.bodyMedium)
}

/** Where it leaves: a bus from its stand ("Steig 3"), a train from its platform ("Gleis 3"). */
@Composable
internal fun platformText(vehicle: VehicleKind?, track: String, changed: Boolean): String =
    stringResource(platformWords(vehicle, changed), track.forDisplay(8)).replace(' ', '\u00A0') // ("Steig 1" kept on one line)

/** The same outside of the screen: in a notification. */
internal fun platformName(context: android.content.Context, vehicle: VehicleKind?, track: String, changed: Boolean): String =
    context.getString(platformWords(vehicle, changed), track.forDisplay(8)).replace(' ', '\u00A0')

private fun platformWords(vehicle: VehicleKind?, changed: Boolean): Int = when (vehicle) {
    VehicleKind.BUS -> if (changed) R.string.busBayChanged else R.string.busBay
    else -> if (changed) R.string.platformChanged else R.string.platform
}
