package org.openwebmap.app.ui

import android.text.format.DateFormat
import androidx.annotation.StringRes
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AssistChip
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import org.openwebmap.app.R
import org.openwebmap.app.core.api.BoardAnswer
import org.openwebmap.app.core.api.BoardFilter
import org.openwebmap.app.core.api.BoardLine
import org.openwebmap.app.core.api.BoardQuery
import org.openwebmap.app.core.api.DEPARTURES_REFRESH_MS
import org.openwebmap.app.core.api.Departure
import org.openwebmap.app.core.api.FIRST_ROWS
import org.openwebmap.app.core.api.NoTimetable
import org.openwebmap.app.core.api.VehicleKind
import org.openwebmap.app.core.api.boardRows
import org.openwebmap.app.core.api.isTrainStation
import org.openwebmap.app.core.api.kindsOf
import org.openwebmap.app.core.api.nextLimit
import org.openwebmap.app.core.api.rowsToAsk
import org.openwebmap.app.core.api.withLines
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.namesOnePlace
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val VehicleKind.label: Int
    get() = when (this) {
        VehicleKind.TRAIN -> R.string.ptRail
        VehicleKind.SUBWAY -> R.string.ptSubway
        VehicleKind.TRAM -> R.string.ptTram
        VehicleKind.BUS -> R.string.ptBus
        VehicleKind.FERRY -> R.string.ptFerry
        VehicleKind.CABLE -> R.string.ptCable
        VehicleKind.PLANE -> R.string.ptPlane
    }

/**
 * What leaves or arrives next at a stop, on its place card (web: transit/Departures.tsx): new every
 * minute while the card is looked at, not behind another app and not after it was closed. Nothing
 * as long as nothing is known of the stop. Use it with the place and the server as `key`.
 */
@Composable
internal fun DepartureBoard(vm: AppViewModel, place: Place, server: String) {
    var arrivals by rememberSaveable { mutableStateOf(false) }
    var filter by rememberSaveable { mutableStateOf(BoardFilter()) }
    var limit by rememberSaveable { mutableIntStateOf(FIRST_ROWS) }
    // by what was asked for: while an answer is on its way (or fails), an earlier one is there
    val answers = remember { mutableStateMapOf<BoardQuery, BoardAnswer>() }
    var failed by remember { mutableStateOf<BoardQuery?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    // (saved like the filter: without them there are no chips to take it back)
    var lines by rememberSaveable { mutableStateOf(emptyList<BoardLine>()) }
    var wider by rememberSaveable { mutableStateOf(false) }
    var now by remember { mutableLongStateOf(vm.now()) }
    var selected by remember { mutableStateOf<Departure?>(null) }
    val zone = zoneAt(place.lngLat)

    val asked = rowsToAsk(limit, filter)
    val board = BoardQuery(arrivals, filter.time)
    val query = board.copy(kind = filter.line?.vehicle ?: filter.kind)
    val owner = LocalLifecycleOwner.current
    // Filling in an address doesn't change the board.
    val station = if (isTrainStation(place)) listOf(place.name, place.localName ?: place.name) + place.otherNames else null
    LaunchedEffect(place.lngLat, station, query, asked, attempt, owner) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                val answer = vm.board(place, server, query.copy(n = asked, wider = wider))
                now = vm.now()
                if (answer != null) {
                    if (answer.wider) wider = true
                    answers[query] = answer
                    lines = withLines(lines, answer.rows)
                }
                failed = query.takeIf { answer == null }
                delay(DEPARTURES_REFRESH_MS)
            }
        }
    }
    // the selected ride stays open, also when its row has left the board
    selected?.let { TripStopsDialog(vm, it, zone, server) { selected = null } }
    // no error on the card of a stop that never had a board
    if (lines.isEmpty() && answers.values.all { it.rows.isEmpty() && it.noTimetable == null }) return

    val answer = answers[query]
    // of all kinds, until the one with more of this kind is there
    val loaded = (answer ?: answers[board])?.rows.orEmpty()
    val rows = boardRows(loaded, filter, now)
    val more = answer?.let { nextLimit(limit, rows.size, it.rows.size, it.asked) }
    val retry: () -> Unit = {
        failed = null
        attempt++
    }
    HorizontalDivider(Modifier.padding(top = 12.dp))
    BoardChoices(arrivals, filter, lines, zone, onArrivals = { arrivals = it; limit = FIRST_ROWS }) {
        filter = it
        limit = FIRST_ROWS
    }
    val ended = answer?.noTimetable
    val noTimetable = if (ended?.partly == true) R.string.noTimetableSome else R.string.noTimetableStop
    when {
        rows.isNotEmpty() -> {
            ended?.let { NoTimetableNote(noTimetable, it) }
            if (failed == query) {
                Row(Modifier.padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        stringResource(R.string.departuresStale),
                        Modifier.weight(1f).testTag("departuresStale"),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.error,
                    )
                    TextButton(onClick = retry) { Text(stringResource(R.string.tryAgain)) }
                }
            }
            val names = loaded.map { it.stopName }.filter { it.isNotBlank() }.distinct()
            // a board of a station and its tram stop: where each one leaves from; and a board of a
            // stop nearby (all the card's own stop had none): which one that is
            val stops = names.size > 1 || names.any { place.name.isNotBlank() && !namesOnePlace(place.name, it) }
            DepartureRows(rows.take(limit), stops, now, zone) { selected = it }
            if (more != null) {
                TextButton(onClick = { limit = more }, Modifier.padding(horizontal = 4.dp).testTag("moreDepartures")) {
                    Text(stringResource(R.string.showMore))
                }
            }
            TransitAttribution()
        }
        failed == query -> StatusRow(stringResource(if (arrivals) R.string.arrivalsError else R.string.departuresError), onRetry = retry)
        answer == null || answer.asked < asked -> StatusRow(stringResource(R.string.loading), loading = true)
        ended != null -> NoTimetableNote(noTimetable, ended)
        else -> StatusRow(stringResource(if (arrivals) R.string.noArrivals else R.string.noDepartures))
    }
}

/** Says from which day on we don't know what runs. */
@Composable
internal fun NoTimetableNote(@StringRes text: Int, ended: NoTimetable) {
    val zone = ZoneId.systemDefault()
    val day = mediumDate(LocalContext.current, ended.from.atStartOfDay(zone).toInstant().toEpochMilli(), zone)
    Text(
        stringResource(text, day),
        Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("noTimetable"),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun BoardChoices(
    arrivals: Boolean,
    filter: BoardFilter,
    lines: List<BoardLine>,
    zone: ZoneId,
    onArrivals: (Boolean) -> Unit,
    onFilter: (BoardFilter) -> Unit,
) {
    val context = LocalContext.current
    val locale = LocalLocale.current.platformLocale
    FlowRow(Modifier.padding(horizontal = 16.dp).testTag("placeDepartures"), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for (which in listOf(false, true)) FilterChip(
            selected = arrivals == which,
            onClick = { onArrivals(which) },
            label = { Text(stringResource(if (which) R.string.arrivals else R.string.departures)) },
            shape = CircleShape,
            modifier = Modifier.testTag(if (which) "boardArrivals" else "boardDepartures"),
        )
        val time = filter.time
        // a second tap goes back to now
        FilterChip(
            selected = time != null,
            onClick = { if (time == null) pickTime(context, null, zone) { onFilter(filter.copy(time = it)) } else onFilter(filter.copy(time = null)) },
            label = { Text(stringResource(R.string.chooseTime)) },
            leadingIcon = { OwmIcon(R.drawable.ic_clock, null, size = 18.dp) },
            shape = CircleShape,
            modifier = Modifier.testTag("boardTime"),
        )
        if (time != null) {
            AssistChip(
                onClick = { pickTime(context, time, zone) { onFilter(filter.copy(time = it)) } },
                label = { Text(clockTime(context, time, zone)) },
                shape = CircleShape,
                modifier = Modifier.testTag("boardClock"),
            )
            AssistChip(
                onClick = { pickDate(context, time, zone) { onFilter(filter.copy(time = it)) } },
                label = { Text(Instant.ofEpochMilli(time).atZone(zone).format(DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, "EEEMMMd"), locale))) },
                leadingIcon = { OwmIcon(R.drawable.ic_calendar, null, size = 18.dp) },
                shape = CircleShape,
                modifier = Modifier.testTag("boardDate"),
            )
        }
        val kinds = kindsOf(lines)
        if (kinds.size > 1) for (kind in kinds) FilterChip(
            selected = filter.kind == kind,
            onClick = { onFilter(filter.copy(kind = kind.takeIf { filter.kind != it }, line = null)) },
            label = { Text(stringResource(kind.label)) },
            leadingIcon = { OwmIcon(kind.icon, null, size = 18.dp) },
            shape = CircleShape,
            modifier = Modifier.testTag("boardKind-${kind.name}"),
        )
        val choices = lines.filter { filter.kind == null || it.vehicle == filter.kind }
        if (choices.size > 1) LineChoice(choices, filter.line) { onFilter(filter.copy(line = it)) }
    }
}

@Composable
private fun LineChoice(choices: List<BoardLine>, line: BoardLine?, onLine: (BoardLine?) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val counts = choices.groupingBy { it.service }.eachCount()

    @Composable
    fun label(choice: BoardLine?, limit: Int): String {
        if (choice == null) return stringResource(R.string.allLines)
        val name = choice.service.forDisplay(limit)
        return if (counts[choice.service] == 1) name else "${stringResource(choice.vehicle.label)} $name"
    }

    Box {
        FilterChip(
            selected = line != null,
            onClick = { open = true },
            label = { Text(label(line, 20)) },
            trailingIcon = { OwmIcon(R.drawable.ic_chevron_down, null, size = 16.dp) },
            shape = CircleShape,
            modifier = Modifier.testTag("boardLine"),
        )
        DropdownMenu(open, onDismissRequest = { open = false }) {
            for (choice in listOf(null) + choices) DropdownMenuItem(
                text = { Text(label(choice, 40)) },
                leadingIcon = choice?.let { { OwmIcon(it.vehicle.icon, null, size = 18.dp) } },
                onClick = {
                    open = false
                    onLine(choice)
                },
                modifier = Modifier.testTag("line-${choice?.service.orEmpty()}"),
            )
        }
    }
}

/** Where it goes; on the board of arrivals: where it comes from. */
@Composable
internal fun Departure.direction(): String =
    if (arrival) stringResource(R.string.fromPlace, origin.forDisplay(60)) else headsign.forDisplay(60)

/** The rows, on the stop's clock. `stops`: with the stop each one leaves from. */
@Composable
private fun DepartureRows(shown: List<Departure>, stops: Boolean, now: Long, zone: ZoneId, onSelect: (Departure) -> Unit) {
    val context = LocalContext.current
    val locale = LocalLocale.current.platformLocale
    LocalTimesNote(shown.map { it.expected to zone })
    GeneralNotices(shown.flatMap { it.notices }, zone, Modifier.padding(horizontal = 16.dp))
    fun day(at: Long): LocalDate = Instant.ofEpochMilli(at).atZone(zone).toLocalDate()
    for ((index, d) in shown.withIndex()) {
        val day = day(d.expected)
        // the rows from here on are of another day
        if (day != day(shown.getOrNull(index - 1)?.expected ?: now)) Text(
            day.format(DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, "EEEEdMMMM"), locale)),
            Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 4.dp).testTag("departureDay").semantics { heading() },
            style = MaterialTheme.typography.labelLarge,
        )
        Row(
            Modifier.fillMaxWidth().testTag("departure-$index")
                .clickable(role = Role.Button, onClickLabel = stringResource(R.string.tripStops)) { onSelect(d) }
                .heightIn(min = 48.dp).padding(horizontal = 16.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.width(64.dp)) {
                // the expected time, as the web board shows it, and by how much that is late
                Text(
                    clockTime(context, d.expected, zone),
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                    textDecoration = if (d.cancelled) TextDecoration.LineThrough else null,
                )
                delayText(d.delayMin)?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.error) }
            }
            // the badges in one column, however long their line's name: the destinations line up
            Box(Modifier.widthIn(min = 76.dp)) { LineBadge(d.vehicle, d.line, d.color, d.textColor) }
            Column(Modifier.weight(1f).padding(start = 8.dp)) {
                Text(d.direction(), style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val notes = listOfNotNull(
                    stringResource(R.string.cancelled).takeIf { d.cancelled },
                    d.stopName.takeIf { stops && it.isNotBlank() }?.forDisplay(40),
                    d.track?.let { platformText(d.vehicle, it, d.trackChanged) },
                )
                if (notes.isNotEmpty()) {
                    Text(
                        notes.joinToString(" · "),
                        style = MaterialTheme.typography.labelMedium,
                        color = if (d.cancelled || d.trackChanged) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                NoticeLine(d.notices, Modifier.padding(top = 2.dp))
            }
            OwmIcon(R.drawable.ic_chevron_right, null, size = 18.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
