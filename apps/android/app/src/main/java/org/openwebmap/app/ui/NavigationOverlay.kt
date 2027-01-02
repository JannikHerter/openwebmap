package org.openwebmap.app.ui

import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.offset
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import kotlinx.coroutines.delay
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.isElsewhere
import org.openwebmap.app.core.geo.toMph
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.Lane
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.ManeuverSign
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.nav.GpsProblem
import org.openwebmap.app.core.nav.NavNotice
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.Progress
import org.openwebmap.app.core.nav.RouteStatus
import org.openwebmap.app.core.nav.Side
import org.openwebmap.app.core.nav.TurnShown
import org.openwebmap.app.core.nav.VoiceMode
import org.openwebmap.app.core.text.AppStrings
import org.openwebmap.app.core.text.eventTitle
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.core.text.tidyInstruction
import org.openwebmap.app.core.text.withOneLanguage
import java.text.DateFormat
import java.time.ZoneId
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlin.math.roundToInt

/** Dark green banner: readable at a glance in daylight and at night, whatever the theme. */
internal val BannerColor = Color(0xFF14532D)

/**
 * Turn-by-turn navigation on the map: the next maneuver at the top, arrival time and "End" at
 * the bottom, the speed in between. Mirrors the web app's Navigation view.
 */
@Composable
fun BoxScope.NavigationOverlay(
    state: NavState,
    following: Boolean,
    voiceUnavailable: Boolean,
    layersAndCredits: @Composable () -> Unit,
    layout: PaneLayout,
    strings: AppStrings,
    onToggleCamera: () -> Unit,
    onVoiceMode: (VoiceMode) -> Unit,
    onStop: () -> Unit,
    onTopHeight: (Int) -> Unit,
    onBottomHeight: (Int) -> Unit,
    onSearch: () -> Unit = {},
    /** The answer to "Were you at the bakery?" (`NavState.question`). */
    onAnswerStop: (Place, Boolean) -> Unit = { _, _ -> },
    onBackToOldRoute: () -> Unit = {},
    /** Over the map above the controls: a closure tapped on the map (NavEventCard), if any. */
    card: (@Composable (Modifier) -> Unit)? = null,
    /** Under "You have arrived": the question how it was (ArrivalRating), if any. */
    arrival: @Composable () -> Unit = {},
) {
    // keep the screen on while navigating (the web app's wake lock)
    val view = LocalView.current
    DisposableEffect(view) {
        view.keepScreenOn = true
        onDispose { view.keepScreenOn = false }
    }
    // the arrival time moves with the clock, not only with the position
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(15_000)
            now = System.currentTimeMillis()
        }
    }
    val locale = Locale.forLanguageTag(strings.locale)
    val compact = layout is PaneLayout.Side && layout.compactNavigation
    // Keep the full width of the footer for the ETA, even on a narrow phone. There the buttons
    // take a second row when they don't fit beside the speed.
    val mapButtons: @Composable (Modifier) -> Unit = { modifier ->
        FlowRow(modifier, horizontalArrangement = Arrangement.End) {
            if (!state.arrived) {
                val tag = if (following) "navOverview" else "navRecenter"
                FilledTonalIconButton(onClick = onToggleCamera, Modifier.testTag(tag)) {
                    if (following) OwmIcon(R.drawable.ic_route, stringResource(R.string.routeOverview))
                    else OwmIcon(R.drawable.ic_locate, stringResource(R.string.recenter))
                }
            }
            if (state.route.mode.motorised && !state.arrived) {
                FilledTonalIconButton(onClick = onSearch, enabled = state.canSearchStops, modifier = Modifier.testTag("navSearch")) {
                    OwmIcon(R.drawable.ic_search, stringResource(R.string.searchAlongDrive))
                }
            }
            layersAndCredits()
        }
    }
    // on the clock of the destination: a drive to Finland arrives on Finnish time
    val arrivalZone = remember(state.destination) { state.destination?.lngLat?.let(::zoneAt) ?: ZoneId.systemDefault() }
    val arrivalAt = state.arrivesAt(now)
    val clock = DateFormat.getTimeInstance(DateFormat.SHORT, locale).apply { timeZone = TimeZone.getTimeZone(arrivalZone) }.format(Date(arrivalAt))
    val elsewhere = isElsewhere(arrivalAt, arrivalZone)
    val eta = if (elsewhere) stringResource(R.string.localTime, clock) else clock
    val banner: @Composable (Modifier) -> Unit = { modifier -> Banner(state, voiceUnavailable, strings, locale, eta, modifier, compact, onAnswerStop, onBackToOldRoute, arrival) }
    val footer: @Composable (Modifier) -> Unit = { modifier ->
        val label = if (compact && elsewhere) stringResource(R.string.navLocalTime, clock) else eta
        Footer(state, strings, locale, label, state.remainingAt(now), onVoiceMode, onStop, modifier, compact)
    }
    when (layout) {
        PaneLayout.Sheet -> {
            Column(Modifier.fillMaxSize()) {
                // Measure the controls first, then the turn. The report fits in the
                // remaining gap and stays out of the map's camera padding.
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.SpaceBetween) {
                    banner(
                        Modifier.fillMaxWidth()
                            // Even with a long sign, leave room for Close and some text.
                            .layout { measurable, constraints ->
                                val reserve = if (card == null) 0 else 64.dp.roundToPx()
                                val turn = measurable.measure(constraints.offset(vertical = -reserve))
                                layout(turn.width, turn.height) { turn.place(0, 0) }
                            }
                            .onSizeChanged { onTopHeight(it.height) }
                            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
                            .padding(8.dp),
                    )
                    card?.invoke(Modifier.fillMaxWidth().padding(horizontal = 8.dp))
                }
                Column(Modifier.fillMaxWidth().onSizeChanged { onBottomHeight(it.height) }) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
                        Speed(state, Modifier.padding(12.dp))
                        Box(Modifier.weight(1f))
                        // the map's credits stay reachable while navigating
                        mapButtons(Modifier.padding(4.dp))
                    }
                    footer(Modifier.fillMaxWidth())
                }
            }
        }
        is PaneLayout.Side -> {
            // Reserve the footer first. On a low window the speed and credits go on
            // the map so the turn and its lanes have the rest of the panel.
            val gap = if (compact) 6.dp else 12.dp
            Column(
                Modifier.align(Alignment.TopStart).width(layout.widthDp.dp).fillMaxSize()
                    .windowInsetsPadding(WindowInsets.safeDrawing).padding(gap),
            ) {
                Column(Modifier.weight(1f).padding(bottom = gap), verticalArrangement = Arrangement.SpaceBetween) {
                    banner(Modifier.fillMaxWidth())
                    if (!compact) {
                        Column {
                            card?.invoke(Modifier.weight(1f, fill = false).fillMaxWidth().padding(bottom = gap))
                            mapButtons(Modifier)
                            Speed(state, Modifier)
                        }
                    }
                }
                Surface(shape = RoundedCornerShape(20.dp), shadowElevation = 6.dp) { footer(Modifier.fillMaxWidth()) }
            }
            if (compact) {
                Column(
                    Modifier.fillMaxSize().padding(start = layout.mapStartDp.dp)
                        .windowInsetsPadding(WindowInsets.safeDrawing).padding(gap),
                    horizontalAlignment = Alignment.End,
                ) {
                    // Leave the footer to the destination clock and End on a short phone.
                    FlowRow(horizontalArrangement = Arrangement.End) {
                        Speed(state, Modifier)
                        VoiceButton(state.voiceMode, onVoiceMode, onMap = true)
                    }
                    if (state.simulated && state.progress != null) {
                        Surface(Modifier.padding(top = 4.dp), shape = RoundedCornerShape(8.dp)) {
                            Text(stringResource(R.string.simulation), Modifier.padding(horizontal = 8.dp), style = MaterialTheme.typography.labelSmall)
                        }
                    }
                    Box(Modifier.weight(1f), contentAlignment = Alignment.BottomEnd) {
                        card?.invoke(Modifier.widthIn(max = 360.dp).fillMaxWidth().padding(top = gap))
                    }
                    mapButtons(Modifier)
                }
            }
        }
        is PaneLayout.Tabletop -> {
            // the turn on the upright half with the map, the controls on the flat half
            Column(Modifier.fillMaxSize()) {
                Box(Modifier.fillMaxWidth().height(layout.mapBottomDp.dp)) {
                    banner(
                        Modifier.align(Alignment.TopCenter).widthIn(max = 520.dp).onSizeChanged { onTopHeight(it.height) }
                            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
                            .padding(8.dp),
                    )
                    Speed(state, Modifier.align(Alignment.BottomStart).padding(12.dp))
                    mapButtons(Modifier.align(Alignment.BottomEnd).padding(4.dp))
                }
                // the fold itself stays empty
                Box(Modifier.height((layout.panelTopDp - layout.mapBottomDp).dp))
                Surface(Modifier.fillMaxWidth().weight(1f), color = MaterialTheme.colorScheme.surface) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        footer(Modifier.fillMaxWidth())
                        card?.invoke(Modifier.weight(1f, fill = false).widthIn(max = 520.dp).fillMaxWidth().padding(8.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun Banner(state: NavState, voiceUnavailable: Boolean, strings: AppStrings, locale: Locale, eta: String, modifier: Modifier, compact: Boolean, onAnswerStop: (Place, Boolean) -> Unit, onBackToOldRoute: () -> Unit, arrival: @Composable () -> Unit) {
    val progress = state.progress
    val next = progress?.next
    Surface(modifier.testTag("navBanner"), shape = RoundedCornerShape(20.dp), color = BannerColor, contentColor = Color.White, shadowElevation = 8.dp) {
        // Extra notices or a long sign can exceed the space above End.
        // Always start a new turn at the top, even after scrolling a long notice.
        val scroll = key(next, state.arrived) { rememberScrollState() }
        val padding = if (compact) Modifier.padding(8.dp) else Modifier.padding(horizontal = 16.dp, vertical = 12.dp)
        Column(Modifier.verticalScroll(scroll).then(padding)) {
            val voiceWarning: @Composable () -> Unit = {
                if (voiceUnavailable && !state.muted && !state.arrived) Text(
                    stringResource(R.string.noLocalVoice),
                    Modifier.padding(bottom = 6.dp).testTag("navNoVoice"),
                    style = MaterialTheme.typography.bodySmall,
                    color = Color(0xFFFDE68A),
                )
            }
            if (!compact) voiceWarning()
            state.gps?.let {
                Text(
                    stringResource(
                        when (it) {
                            GpsProblem.DENIED -> R.string.gpsDenied
                            GpsProblem.UNAVAILABLE -> R.string.gpsUnavailable
                            GpsProblem.WAITING -> R.string.gpsWaiting
                        },
                    ),
                    Modifier.padding(bottom = 6.dp).testTag("navGps").semantics { liveRegion = LiveRegionMode.Polite },
                    style = MaterialTheme.typography.bodyMedium,
                    color = Color(0xFFFDE68A),
                )
            }
            if (state.status != RouteStatus.READY && !state.arrived) {
                Text(
                    stringResource(routeStatusText(state)),
                    Modifier.padding(bottom = 6.dp).testTag("navStatus").semantics { liveRegion = LiveRegionMode.Polite },
                    style = MaterialTheme.typography.bodyMedium,
                    color = Color(0xFFFDE68A),
                )
            }
            state.question?.let { stop -> StopQuestion(stop.name) { onAnswerStop(stop, it) } }
            when {
                state.arrived -> Column {
                    val gap = state.destinationGapM
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        OwmIcon(R.drawable.ic_arrive, null, size = 44.dp)
                        Column(Modifier.padding(start = 16.dp)) {
                            val message = gap?.let { stringResource(R.string.routeEndsShort, displayDistance(it, locale)) }
                                ?: stringResource(R.string.arrived)
                            Text(message, Modifier.testTag("navArrived"), fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
                            val side = when (state.arrivalSide) {
                                Side.RIGHT -> stringResource(R.string.destinationRight)
                                Side.LEFT -> stringResource(R.string.destinationLeft)
                                null -> null
                            }
                            Text(listOfNotNull(state.destination?.name, side).joinToString(" · "), maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                    }
                    if (gap == null) arrival()
                }
                // no position for a while: where the car is on the way to that turn is not
                // known, so it is told as the turn of the last position, without a distance
                next != null && state.turnShown == TurnShown.LAST_KNOWN -> Text(
                    stringResource(
                        R.string.lastKnownTurn,
                        tidyInstruction(withOneLanguage(next.instruction, next.streetNames, strings.language), strings.language),
                    ),
                    Modifier.testTag("navLastTurn"),
                    fontSize = 18.sp,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
                next != null && state.turnShown == TurnShown.LIVE -> Row(verticalAlignment = Alignment.CenterVertically) {
                    OwmIcon(maneuverIcon(next.type, next.driveOnLeft), null, size = if (compact) 36.dp else 52.dp)
                    Column(Modifier.padding(start = if (compact) 8.dp else 16.dp)) {
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                displayDistance(progress.distanceToNextM, locale),
                                Modifier.testTag("navDistance"),
                                fontSize = if (compact) 22.sp else 28.sp,
                                fontWeight = FontWeight.Bold,
                            )
                            Box(Modifier.weight(1f))
                            StepsButton(state.maneuvers, progress, strings, locale, eta)
                        }
                        Text(
                            tidyInstruction(withOneLanguage(next.instruction, next.streetNames, strings.language), strings.language),
                            // read out when the instruction changes, not the distance every second
                            Modifier.testTag("navInstruction").semantics { liveRegion = LiveRegionMode.Polite },
                            fontSize = if (compact) 16.sp else 18.sp,
                            lineHeight = if (compact) 20.sp else TextUnit.Unspecified,
                            maxLines = 3,
                            overflow = TextOverflow.Ellipsis,
                        )
                        // Keep the lanes with the turn, ahead of any scrolling sign or warning.
                        if (compact) state.lanes?.let { Lanes(it, compact = true) }
                        // a landmark at the turn, from the map's POIs (web: Navigation.tsx's nav-sub)
                        state.landmark?.let {
                            Text(stringResource(R.string.landmarkAt, it), Modifier.testTag("navLandmark"), fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        next.sign?.let { SignLine(it) }
                    }
                }
                // a good position beside the route (a car park, a square): where to go
                state.turnShown == TurnShown.TO_ROUTE ->
                    Text(stringResource(R.string.toRoute), Modifier.testTag("navToRoute"), fontSize = 18.sp)
                state.gps == null && state.status == RouteStatus.READY -> Text(stringResource(R.string.locating), fontSize = 18.sp)
            }
            if (compact) voiceWarning()
            else if (state.turnShown == TurnShown.LIVE) state.lanes?.let { Lanes(it, compact = false) }
            // A reroute can pick a path beside steps after the user left the planner.
            if (state.status == RouteStatus.READY) {
                for (i in state.route.wheelchairEnds) {
                    if (i == 0 && (state.arrived || (state.progress?.nextIndex ?: 0) > 1)) continue
                    val name = state.waypoints.getOrNull(i)?.name ?: stringResource(R.string.myLocation)
                    NoticeLine(R.drawable.ic_warning, stringResource(R.string.wheelchairNearbyPath, name), maxLines = 3)
                }
            }
            if (!state.arrived) {
                if (state.route.timeRestricted) NoticeLine(R.drawable.ic_warning, stringResource(R.string.routeTimeRestricted))
                else if (state.route.passesClosure) NoticeLine(R.drawable.ic_warning, stringResource(R.string.routePassesClosure))
                else if (state.route.trafficIncomplete) {
                    val full = stringResource(R.string.routeTrafficIncomplete)
                    NoticeLine(
                        R.drawable.ic_warning, stringResource(R.string.routeTrafficIncompleteNav),
                        Modifier.clearAndSetSemantics { contentDescription = full },
                    )
                } else if (state.route.onPhone && state.route.mode.motorised && state.notice == null && state.ahead == null) {
                    NoticeLine(R.drawable.ic_warning, stringResource(R.string.routeOnPhone), maxLines = 3)
                }
                when (val notice = state.notice) {
                    is NavNotice.Faster -> NoticeLine(R.drawable.ic_directions, stringResource(R.string.fasterRoute, (notice.savingS / 60).roundToInt()))
                    NavNotice.ClosedAhead -> NoticeLine(R.drawable.ic_directions, stringResource(R.string.closedAhead))
                    null -> Unit
                }
                if (state.wayBack != null) TextButton(
                    onClick = onBackToOldRoute,
                    modifier = Modifier.testTag("navBackToOldRoute").padding(top = 4.dp).heightIn(min = 48.dp),
                    colors = ButtonDefaults.textButtonColors(containerColor = Color.White.copy(alpha = 0.18f), contentColor = Color.White),
                ) { Text(stringResource(R.string.backToOldRoute), style = MaterialTheme.typography.labelLarge) }
                state.ahead?.let { ahead ->
                    val delay = ahead.event.delayMinutes?.takeIf { it > 0 }?.let { " · " + stringResource(R.string.delay, it) } ?: ""
                    NoticeLine(R.drawable.ic_traffic, "${eventTitle(ahead.event, strings)}$delay · ${displayDistance(ahead.aheadM, locale)}")
                }
                val after = progress?.after
                if (after != null && next != null && !next.isArrival && progress.distanceToNextM < 600 &&
                    state.turnShown == TurnShown.LIVE
                ) {
                    Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(stringResource(R.string.thenLabel), Modifier.padding(end = 6.dp), style = MaterialTheme.typography.bodyMedium)
                        // for a screen reader the arrow is the instruction it stands for
                        OwmIcon(
                            maneuverIcon(after.type, after.driveOnLeft),
                            tidyInstruction(withOneLanguage(after.instruction, after.streetNames, strings.language), strings.language),
                            size = 20.dp,
                        )
                    }
                }
            }
        }
    }
}

/** Only composed with a live turn, so losing GPS, rerouting or arriving also dismisses the list. */
@Composable
private fun StepsButton(turns: List<Maneuver>, progress: Progress, strings: AppStrings, locale: Locale, eta: String) {
    var open by remember { mutableStateOf(false) }
    val title = stringResource(R.string.steps)
    Row(
        Modifier.testTag("navSteps").clip(CircleShape).background(Color.White.copy(alpha = 0.18f))
            .clickable(role = Role.Button) { open = true }.padding(horizontal = 10.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(title, style = MaterialTheme.typography.labelLarge, maxLines = 1)
        OwmIcon(R.drawable.ic_chevron_down, null, size = 18.dp)
    }
    if (!open) return
    // NavigationSession falls back to the last maneuver when no shape index is still ahead.
    val first = if (progress.nextIndex < 0) turns.lastIndex else progress.nextIndex
    Dialog(onDismissRequest = { open = false }) {
        Surface(Modifier.testTag("navItinerary"), shape = RoundedCornerShape(20.dp)) {
            Column {
                PanelHeader(title, onBack = { open = false }) {
                    Text(eta, Modifier.padding(end = 8.dp).testTag("navStepsEta"), style = MaterialTheme.typography.titleMedium)
                }
                HorizontalDivider()
                // Keep the row being read as earlier turns drop off, but reset on a new route.
                key(IdentityKey(turns)) {
                    LazyColumn(Modifier.testTag("navStepsList")) {
                        items(turns.size - first, key = { first + it }) { offset ->
                            val index = first + offset
                            val turn = turns[index]
                            // Valhalla lengths run FROM a maneuver to the next one.
                            val distance = if (offset == 0) progress.distanceToNextM else turns[index - 1].lengthM
                            Row(
                                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                OwmIcon(maneuverIcon(turn.type, turn.driveOnLeft), null, size = 26.dp)
                                Column(Modifier.padding(start = 16.dp)) {
                                    Text(displayDistance(distance, locale), color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelLarge)
                                    Text(tidyInstruction(withOneLanguage(turn.instruction, turn.streetNames, strings.language), strings.language))
                                }
                            }
                            HorizontalDivider(Modifier.padding(start = 58.dp))
                        }
                    }
                }
            }
        }
    }
}

/** The lanes before the next turn, those to take bright (web: `.nav-lanes`). */
@Composable
private fun Lanes(lanes: List<Lane>, compact: Boolean) {
    val label = stringResource(R.string.lanes)
    Column(Modifier.padding(top = if (compact) 4.dp else 10.dp)) {
        HorizontalDivider(color = Color.White.copy(alpha = 0.25f))
        Row(
            Modifier.padding(top = if (compact) 4.dp else 8.dp).testTag("navLanes").semantics(mergeDescendants = true) { contentDescription = label },
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            for (lane in lanes) {
                Box(
                    Modifier.size(if (compact) 28.dp else 34.dp).clip(RoundedCornerShape(6.dp))
                        .background(if (lane.valid) Color.White.copy(alpha = 0.22f) else Color.Black.copy(alpha = 0.18f))
                        .alpha(if (lane.valid) 1f else 0.45f),
                    contentAlignment = Alignment.Center,
                ) {
                    OwmIcon(laneIcon(lane), null, size = 22.dp)
                }
            }
        }
    }
}

/** "Exit 16 · A 3 A 4 · Oberhausen / Frankfurt" under the instruction. */
@Composable
private fun SignLine(sign: ManeuverSign) {
    val parts = buildList {
        sign.exitNumber?.let { add(stringResource(R.string.exitNumber, it)) }
        if (sign.branch.isNotEmpty()) add(sign.branch.joinToString(" "))
        if (sign.toward.isNotEmpty()) add(sign.toward.joinToString(" / "))
    }
    if (parts.isNotEmpty()) {
        Text(parts.joinToString(" · "), Modifier.padding(top = 2.dp), style = MaterialTheme.typography.bodyMedium, color = Color(0xFFBBF7D0), maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

/** "Were you at the bakery?", with buttons to hit while driving. */
@Composable
private fun StopQuestion(name: String, onAnswer: (Boolean) -> Unit) {
    Column(Modifier.padding(bottom = 8.dp).testTag("navQuestion")) {
        Text(
            stringResource(R.string.stopVisited, name),
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            fontWeight = FontWeight.SemiBold,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        Row(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for ((visited, text) in listOf(true to R.string.stopVisitedYes, false to R.string.stopVisitedNo)) {
                FilledTonalButton({ onAnswer(visited) }, Modifier.weight(1f).heightIn(min = 48.dp)) { Text(stringResource(text)) }
            }
        }
    }
}

@Composable
private fun NoticeLine(icon: Int, text: String, modifier: Modifier = Modifier, maxLines: Int = 2) {
    Row(modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        OwmIcon(icon, null, size = 18.dp)
        Text(text, Modifier.padding(start = 8.dp), style = MaterialTheme.typography.bodyMedium, maxLines = maxLines, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * Round speed-limit sign and the current speed (red when clearly above the limit), both in the
 * unit of the signs at the road, whatever unit distances are shown in.
 */
@Composable
private fun Speed(state: NavState, modifier: Modifier) {
    if (state.arrived || state.gps != null) return
    val kmh = state.fix?.speedMps?.takeIf { it >= 0 }?.let { it * 3.6 }
    val limit = state.speedLimit?.takeIf { it.known }
    if (kmh == null && limit == null) return
    val over = limit?.kph != null && kmh != null && kmh.roundToInt() > limit.kph * 1.05 + 2
    val posted = limit?.kph?.let { if (state.mph) toMph(it.toDouble()) else it }
    Row(modifier.testTag("navSpeed"), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        if (limit != null) {
            val label = posted?.let { stringResource(if (state.mph) R.string.speedLimitMph else R.string.speedLimit, it) }
                ?: stringResource(R.string.noSpeedLimit)
            Box(
                Modifier.size(52.dp).clip(CircleShape).background(if (limit.kph != null) Color(0xFFDC2626) else Color(0xFF374151))
                    .padding(5.dp).clip(CircleShape).background(Color.White).semantics { contentDescription = label },
                contentAlignment = Alignment.Center,
            ) {
                Text(posted?.toString() ?: "∕", color = Color(0xFF111827), fontWeight = FontWeight.Bold, fontSize = 18.sp)
            }
        }
        if (kmh != null) {
            Surface(shape = RoundedCornerShape(14.dp), shadowElevation = 4.dp, color = MaterialTheme.colorScheme.surface) {
                Column(Modifier.padding(horizontal = 12.dp, vertical = 4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("${if (state.mph) toMph(kmh) else kmh.roundToInt()}", fontWeight = FontWeight.Bold, fontSize = 20.sp, color = if (over) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
                    Text(if (state.mph) "mph" else "km/h", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}

internal fun voiceIcon(mode: VoiceMode): Int = when (mode) {
    VoiceMode.FULL -> R.drawable.ic_volume
    VoiceMode.ALERTS_ONLY -> R.drawable.ic_bell
    VoiceMode.MUTED -> R.drawable.ic_volume_off
}

private fun voiceLabel(mode: VoiceMode): Int = when (mode) {
    VoiceMode.FULL -> R.string.voiceFull
    VoiceMode.ALERTS_ONLY -> R.string.voiceAlertsOnly
    VoiceMode.MUTED -> R.string.voiceMuted
}

@Composable
internal fun VoiceMenu(mode: VoiceMode, onSelect: (VoiceMode) -> Unit, anchor: @Composable (String, () -> Unit) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        anchor(stringResource(voiceLabel(mode))) { open = true }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            for (choice in VoiceMode.entries) {
                DropdownMenuItem(
                    text = { Text(stringResource(voiceLabel(choice))) },
                    leadingIcon = { OwmIcon(voiceIcon(choice), null) },
                    trailingIcon = { if (mode == choice) OwmIcon(R.drawable.ic_check, null) },
                    modifier = Modifier.testTag("voice:${choice.name}").semantics { selected = mode == choice },
                    onClick = { open = false; onSelect(choice) },
                )
            }
        }
    }
}

@Composable
private fun VoiceButton(mode: VoiceMode, onVoiceMode: (VoiceMode) -> Unit, onMap: Boolean = false) {
    VoiceMenu(mode, onVoiceMode) { label, open ->
        IconButton(
            onClick = open,
            modifier = Modifier.testTag("navVoice").semantics { stateDescription = label },
            colors = if (onMap) IconButtonDefaults.filledTonalIconButtonColors() else IconButtonDefaults.iconButtonColors(),
        ) { OwmIcon(voiceIcon(mode), stringResource(R.string.voiceGuidance)) }
    }
}

@Composable
private fun Footer(
    state: NavState,
    strings: AppStrings,
    locale: Locale,
    eta: String,
    remainingS: Double,
    onVoiceMode: (VoiceMode) -> Unit,
    onStop: () -> Unit,
    modifier: Modifier,
    compact: Boolean,
) {
    Surface(modifier.testTag("navFooter"), color = MaterialTheme.colorScheme.surface, shadowElevation = 12.dp) {
        Row(
            Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
                .padding(start = if (compact) 8.dp else 16.dp, end = if (compact) 8.dp else 12.dp)
                .padding(vertical = if (compact) 4.dp else 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                val progress = state.progress
                if (progress != null && !state.arrived) {
                    // Keep the destination clock and its qualifier on one line without displacing the lanes.
                    Text(
                        eta, Modifier.testTag("navEta"),
                        fontSize = if (compact) 20.sp else 22.sp,
                        letterSpacing = if (compact) 0.sp else TextUnit.Unspecified,
                        autoSize = if (compact) TextAutoSize.StepBased(14.sp, 20.sp, 1.sp) else null,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = if (compact) 1 else 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        "${formatDuration(remainingS, strings)} · ${displayDistance(progress.remainingM, locale)}",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodyMedium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                } else if (!state.arrived) {
                    Text(stringResource(if (state.simulated) R.string.simulation else R.string.locating), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (!compact && state.simulated && progress != null) {
                    Text(stringResource(R.string.simulation), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                }
            }
            if (!compact) VoiceButton(state.voiceMode, onVoiceMode)
            Button(
                onClick = onStop,
                // Keep a generous target for "End" while letting longer translations use the padding.
                (if (compact) Modifier.widthIn(min = 88.dp) else Modifier).testTag("navStop"),
                contentPadding = if (compact) PaddingValues(8.dp) else ButtonDefaults.ContentPadding,
                colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error, contentColor = MaterialTheme.colorScheme.onError),
            ) { Text(stringResource(R.string.stopNavigation)) }
        }
    }
}

/** What a screen says while the route is not the one to follow (web: Navigation.tsx `nav-status`). */
internal fun routeStatusText(state: NavState): Int = when {
    state.status != RouteStatus.REROUTING -> R.string.rerouteFailed
    state.toTrip -> R.string.routeFromHere
    else -> R.string.rerouting
}

/** How long a closure's card stays when it isn't touched (longer when accessibility asks for it). */
private const val NAV_EVENT_SHOWN_MS = 10_000L

/**
 * A closure or roadworks tapped on the map while navigating (web: the popup at its dot, which
 * stays while driving too). It closes by itself, so the driver need not reach for the ×, unless
 * the user touched it to read on.
 */
@Composable
internal fun NavEventCard(event: TrafficEvent, load: Load, strings: AppStrings, onClose: () -> Unit, modifier: Modifier = Modifier) {
    var held by remember(event.id) { mutableStateOf(false) }
    val close by rememberUpdatedState(onClose)
    val accessibility = LocalAccessibilityManager.current
    LaunchedEffect(event.id, held) {
        if (held) return@LaunchedEffect
        val shownMs = accessibility?.calculateRecommendedTimeoutMillis(
            NAV_EVENT_SHOWN_MS,
            containsIcons = true,
            containsText = true,
            containsControls = true,
        ) ?: NAV_EVENT_SHOWN_MS
        // (Long.MAX_VALUE: the user's accessibility settings keep it until closed)
        if (shownMs == Long.MAX_VALUE) return@LaunchedEffect
        delay(shownMs)
        close()
    }
    Surface(
        modifier.testTag("navEventCard").pointerInput(event.id) {
            // any touch holds it (without taking the touch: the × and scrolling still work)
            awaitEachGesture {
                awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                held = true
            }
        },
        shape = RoundedCornerShape(16.dp),
        shadowElevation = 6.dp,
    ) {
        // A short window may leave only a few lines. Scroll the heading with the
        // details so both remain readable, but keep Close in reach throughout.
        Row(Modifier.heightIn(max = 260.dp).padding(start = 16.dp, end = 4.dp)) {
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(top = 8.dp, bottom = 12.dp)) {
                Text(
                    eventHeading(event, strings),
                    Modifier.padding(bottom = 4.dp).semantics { heading() },
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                EventDetails(event, load, strings)
            }
            IconButton(onClick = onClose, Modifier.testTag("navEventClose")) { OwmIcon(R.drawable.ic_close, stringResource(R.string.close)) }
        }
    }
}
