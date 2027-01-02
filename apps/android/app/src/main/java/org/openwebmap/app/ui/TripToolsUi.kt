package org.openwebmap.app.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.importer.GpxTrack
import org.openwebmap.app.core.importer.MAX_TRACK_M
import org.openwebmap.app.core.importer.MAX_TRACK_FILE_BYTES
import org.openwebmap.app.core.importer.parseTracks
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.outing.ApproachMode
import org.openwebmap.app.core.text.formatDuration
import java.util.Locale
import org.openwebmap.app.core.trip.isLoop
import org.openwebmap.app.core.trip.longDriveLoop
import org.openwebmap.app.core.trip.loopLengthsKm
import org.openwebmap.app.data.Prefs

/**
 * Round trips, a trip by junction numbers, a fair place to meet and following a GPX file, for
 * the street modes (web: trip/TripTools.tsx). The "Trip tools" chip under the mode tabs opens
 * this card.
 */
@Composable
fun TripTools(vm: AppViewModel, ui: UiState, prefs: Prefs) {
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("tripTools"), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (prefs.mode != TravelMode.CAR && ui.outing == null) PlanOuting(vm)
        RoundTrip(vm, ui, prefs.mode)
        // a junction trip is routed without the check for steps a wheelchair route gets
        if (prefs.mode == TravelMode.BIKE || (prefs.mode == TravelMode.WALK && !prefs.wheelchair)) JunctionRoute(vm, prefs.mode)
        MeetingPoint(vm, ui, prefs)
        FollowTrack(vm, ui)
    }
}

@Composable
private fun ToolTitle(text: String) = Text(text, Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.labelLarge)

@Composable
private fun Hint(text: String, error: Boolean = false, tag: String? = null) = Text(
    text,
    Modifier.padding(horizontal = 16.dp).let { m -> tag?.let { m.testTag(it) } ?: m },
    style = MaterialTheme.typography.bodySmall,
    color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
)

/** Starts an Outing around this walk or bike trip (it is the Tour): ways there and back (web: TripTools' PlanOuting). */
@Composable
private fun PlanOuting(vm: AppViewModel) {
    Column {
        ToolTitle(stringResource(R.string.outingPlan))
        Hint(stringResource(R.string.outingPlanHint))
        Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = { vm.setOuting(ApproachMode.TRANSIT) }, Modifier.testTag("outingPlanTransit")) {
                OwmIcon(R.drawable.ic_train, null, size = 16.dp)
                Text(stringResource(R.string.outingByTransit), Modifier.padding(start = 6.dp))
            }
            OutlinedButton(onClick = { vm.setOuting(ApproachMode.CAR) }, Modifier.testTag("outingPlanCar")) {
                OwmIcon(R.drawable.ic_car, null, size = 16.dp)
                Text(stringResource(R.string.outingByCar), Modifier.padding(start = 6.dp))
            }
        }
    }
}

@Composable
private fun RoundTrip(vm: AppViewModel, ui: UiState, mode: TravelMode) {
    val choices = loopLengthsKm(mode)
    var km by rememberSaveable(mode) { mutableStateOf(choices[1]) }
    val stopName = stringResource(R.string.roundTripPoint)
    val stops = listOf(ui.from?.lngLat) + ui.via.map { it.lngLat } + listOf(ui.to?.lngLat)
    val loop = isLoop(stops)
    val replaces = !loop && (ui.via.isNotEmpty() || ui.to != null)
    val lengthLabel = stringResource(R.string.roundTripLength)
    val locale = Locale.forLanguageTag(vm.strings.locale)
    Column {
        ToolTitle(stringResource(R.string.roundTrip))
        Row(
            Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp).semantics { contentDescription = lengthLabel },
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            for (c in choices) FilterChip(km == c, { km = c }, { Text(displayDistance(c * 1000.0, locale)) }, Modifier.testTag("loop$c"))
        }
        OutlinedButton(onClick = { vm.roundTrip(km, stopName) }, Modifier.padding(horizontal = 16.dp).testTag("roundTripPlan")) {
            OwmIcon(R.drawable.ic_directions, null, size = 16.dp)
            Text(stringResource(if (loop) R.string.roundTripAnother else R.string.roundTripPlan), Modifier.padding(start = 6.dp))
        }
        val route = ui.route
        if (mode == TravelMode.CAR && ui.routeLoad == RouteLoad.READY && route != null &&
            longDriveLoop(stops, km, ui.loopBearing, route.lengthM)
        ) {
            Hint(stringResource(R.string.roundTripLong, displayDistance(route.lengthM, locale)))
        }
        // (the start may be the device's position: then there is always one, once it is known)
        if (ui.from == null && !vm.hasLocationPermission) Hint(stringResource(R.string.roundTripNeedsStart))
        if (replaces) Hint(stringResource(R.string.roundTripReplaces))
    }
}

@Composable
private fun JunctionRoute(vm: AppViewModel, mode: TravelMode) {
    val limit = displayDistance(MAX_TRACK_M, Locale.forLanguageTag(vm.strings.locale))
    val resources = LocalResources.current
    // Keep the text, but cancel any plan for the previous network.
    val scope = key(mode) { rememberCoroutineScope() }
    var text by rememberSaveable { mutableStateOf("") }
    // The job is cancelled when this screen is recreated, so don't restore its spinner.
    var busy by remember(mode) { mutableStateOf(false) }
    var error by rememberSaveable(mode) { mutableStateOf<String?>(null) }
    val focus = LocalFocusManager.current
    fun plan() {
        focus.clearFocus()
        error = null
        busy = true
        scope.launch {
            val outcome = vm.planJunctions(text) { resources.getString(R.string.junctionN, it) }
            busy = false
            error = when (outcome) {
                JunctionsOutcome.Planned -> null
                JunctionsOutcome.Invalid -> resources.getString(R.string.junctionsInvalid)
                JunctionsOutcome.TooFew -> resources.getString(R.string.junctionsTooFew)
                JunctionsOutcome.TooMany -> resources.getString(R.string.junctionsTooMany)
                JunctionsOutcome.TooLong -> resources.getString(R.string.trackTooLong, limit)
                JunctionsOutcome.Failed -> resources.getString(R.string.junctionsFailed)
                is JunctionsOutcome.Missing ->
                    if (outcome.after != null) resources.getString(R.string.junctionNotNear, outcome.number, outcome.after)
                    else resources.getString(R.string.junctionNotFound, outcome.number)
            }
        }
    }
    Column {
        ToolTitle(stringResource(if (mode == TravelMode.BIKE) R.string.junctionsCycling else R.string.junctionsHiking))
        Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = text,
                onValueChange = { text = it },
                label = { Text(stringResource(R.string.junctionsNumbers)) },
                placeholder = { Text(stringResource(R.string.junctionsPlaceholder)) },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Go),
                keyboardActions = KeyboardActions(onGo = { if (!busy) plan() }),
                modifier = Modifier.weight(1f).testTag("junctionNumbers"),
            )
            TextButton(onClick = ::plan, enabled = !busy, modifier = Modifier.testTag("junctionsPlan")) {
                Text(stringResource(if (busy) R.string.routing else R.string.junctionsPlan))
            }
        }
        Hint(stringResource(R.string.junctionsHint))
        error?.let { Hint(it, error = true, tag = "junctionsError") }
    }
}

@Composable
private fun MeetingPoint(vm: AppViewModel, ui: UiState, prefs: Prefs) {
    // a loop or a GPX track is one person's trip, not several people meeting
    val loop = isLoop(listOf(ui.from?.lngLat) + ui.via.map { it.lngLat } + listOf(ui.to?.lngLat))
    if (ui.to == null || loop || ui.activeTrack != null) return
    val myLocation = stringResource(R.string.myLocation)
    val search = ui.meetingShown(prefs)
    val meeting = search?.places.orEmpty()
    val load = search?.load ?: Load.IDLE
    val names = listOf(ui.from?.name ?: myLocation) + ui.via.map { it.name } + ui.to.name
    Column {
        ToolTitle(stringResource(R.string.meetingPoint))
        OutlinedButton(
            onClick = vm::findMeetingPlaces,
            enabled = load != Load.LOADING && !(prefs.mode == TravelMode.CAR && prefs.routeOptions.invalidTruck),
            modifier = Modifier.padding(horizontal = 16.dp).testTag("meetingFind"),
        ) {
            OwmIcon(R.drawable.ic_pin, null, size = 16.dp)
            Text(
                stringResource(if (load == Load.LOADING) R.string.meetingSearching else R.string.meetingFind),
                Modifier.padding(start = 6.dp),
            )
        }
        when {
            load == Load.ERROR -> Hint(stringResource(R.string.meetingFailed), error = true)
            load == Load.DONE && search?.places == null -> Hint(stringResource(R.string.meetingNoRoute))
            load == Load.DONE && meeting.isEmpty() -> Hint(stringResource(R.string.meetingNone))
        }
        meeting.forEachIndexed { i, m ->
            Row(
                Modifier.fillMaxWidth().clickable(role = Role.Button) { vm.showPlace(m.place) }.padding(horizontal = 16.dp, vertical = 6.dp).testTag("meetingPlace$i"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("${i + 1}", Modifier.padding(end = 12.dp), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
                Column {
                    Text(m.place.name, style = MaterialTheme.typography.bodyLarge)
                    Text(
                        m.timesS.mapIndexed { p, t -> "${names.getOrNull(p).orEmpty()}: ${formatDuration(t, vm.strings)}" }.joinToString(" · "),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@Composable
private fun FollowTrack(vm: AppViewModel, ui: UiState) {
    val context = LocalContext.current
    val resources = LocalResources.current
    val scope = rememberCoroutineScope()
    var preview by rememberSaveable { mutableStateOf(false) }
    var choices by remember { mutableStateOf<List<GpxTrack>?>(null) }
    val open = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        val original = preview
        scope.launch {
            val text = withContext(Dispatchers.IO) {
                runCatching {
                    context.contentResolver.openInputStream(uri)?.use { input ->
                        val bytes = input.readNBytesCompat(MAX_TRACK_FILE_BYTES + 1)
                        if (bytes.size > MAX_TRACK_FILE_BYTES) "" else bytes.toString(Charsets.UTF_8)
                    }
                }.getOrNull().orEmpty()
            }
            val tracks = withContext(Dispatchers.Default) { parseTracks(text) }
            val only = tracks.singleOrNull()
            if (original && tracks.isNotEmpty()) {
                vm.previewGpx(tracks)
            } else if (only != null && only.distanceM <= MAX_TRACK_M) {
                vm.followTrack(only, resources.getString(R.string.trackStart), resources.getString(R.string.trackEnd))
            } else choices = tracks
        }
    }
    Column {
        ToolTitle(stringResource(R.string.trackFollow))
        if (ui.activeTrack != null) {
            Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "${stringResource(R.string.trackActive)} ${stringResource(R.string.trackNotShared)}",
                    Modifier.weight(1f).testTag("trackActive"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                TextButton(onClick = vm::clearTrack, Modifier.testTag("trackClear")) { Text(stringResource(R.string.trackClear)) }
            }
        } else {
            // GPX files come with all sorts of types (often application/octet-stream)
            fun pick(original: Boolean) {
                preview = original
                runCatching { open.launch(arrayOf("*/*")) }.onFailure { choices = emptyList() }
            }
            OutlinedButton(
                onClick = { pick(true) },
                modifier = Modifier.padding(horizontal = 16.dp).testTag("trackOriginal"),
            ) {
                OwmIcon(R.drawable.ic_download, null, size = 16.dp)
                Text(stringResource(R.string.trackOriginal), Modifier.padding(start = 6.dp))
            }
            TextButton(
                onClick = { pick(false) },
                modifier = Modifier.padding(horizontal = 16.dp).testTag("trackChoose"),
            ) {
                Text(stringResource(R.string.trackChoose))
            }
        }
        choices?.let { TrackDialog(vm, it, fromSettings = false, onClose = { choices = null }) }
    }
}

/** Show every recorded line before asking for directions. */
@Composable
internal fun TrackPreview(vm: AppViewModel, tracks: List<GpxTrack>) {
    val locale = Locale.forLanguageTag(vm.strings.locale)
    val length = remember(tracks) { tracks.sumOf { it.segments.sumOf(::lineLength) } }
    var routing by rememberSaveable { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().testTag("trackPreview")) {
        PanelHeader(stringResource(R.string.trackOriginal), onBack = { vm.back() })
        ToolTitle(displayDistance(length, locale))
        Hint(stringResource(R.string.trackOriginalHint))
        if (tracks.any { it.distanceM <= MAX_TRACK_M }) {
            OutlinedButton(onClick = { routing = true }, modifier = Modifier.padding(horizontal = 16.dp).testTag("trackDirections")) {
                Text(stringResource(R.string.directions))
            }
        }
        if (routing) TrackDialog(vm, tracks, fromSettings = true, onClose = { routing = false })
    }
}

/** Show the choice or error even when the file button was at the bottom of the sheet. */
@Composable
internal fun TrackDialog(vm: AppViewModel, tracks: List<GpxTrack>, fromSettings: Boolean, onClose: () -> Unit) {
    val locale = Locale.forLanguageTag(vm.strings.locale)
    val choose = tracks.any { it.distanceM <= MAX_TRACK_M }
    var mode by rememberSaveable { mutableStateOf(vm.prefs.value.mode) }
    val start = stringResource(R.string.trackStart)
    val end = stringResource(R.string.trackEnd)
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(stringResource(if (choose && tracks.size > 1) R.string.trackPick else R.string.trackFollow)) },
        text = {
            // In landscape at large text sizes the instructions alone can fill the dialog.
            LazyColumn {
                if (fromSettings && choose) item {
                    Text(stringResource(R.string.importTracks))
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        for (option in TravelMode.entries) {
                            FilterChip(mode == option, { mode = option }, { Text(stringResource(option.label)) })
                        }
                    }
                }
                if (tracks.isEmpty()) item { Text(stringResource(R.string.trackInvalid), Modifier.testTag("trackError")) }
                if (tracks.any { it.distanceM > MAX_TRACK_M }) item {
                    Text(stringResource(R.string.trackTooLong, displayDistance(MAX_TRACK_M, locale)), Modifier.testTag("trackError"))
                }
                if (choose) {
                    itemsIndexed(tracks) { i, track ->
                        TextButton(
                            onClick = {
                                onClose()
                                vm.followTrack(track, start, end, mode.takeIf { fromSettings })
                            },
                            enabled = track.distanceM <= MAX_TRACK_M,
                            modifier = Modifier.fillMaxWidth().testTag("trackChoice$i"),
                        ) {
                            val name = track.name.ifEmpty { stringResource(if (tracks.size == 1) R.string.trackChoose else R.string.trackFollow) }
                            Text(if (tracks.size == 1) name else "${i + 1}. $name", Modifier.weight(1f).padding(end = 8.dp))
                            Text(displayDistance(track.distanceM, locale))
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onClose) { Text(stringResource(if (choose) R.string.cancel else R.string.close)) }
        },
    )
}

/** Up to `limit` bytes of a stream (InputStream.readNBytes needs API 33). */
private fun java.io.InputStream.readNBytesCompat(limit: Int): ByteArray {
    val out = java.io.ByteArrayOutputStream()
    val buffer = ByteArray(64 * 1024)
    while (out.size() < limit) {
        val n = read(buffer, 0, minOf(buffer.size, limit - out.size()))
        if (n < 0) break
        out.write(buffer, 0, n)
    }
    return out.toByteArray()
}
