package org.openwebmap.app.ui

import android.content.ActivityNotFoundException
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.text.NumberFormat
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.openwebmap.app.R
import org.openwebmap.app.core.file.OpenFile
import org.openwebmap.app.core.file.isTrack
import org.openwebmap.app.core.file.lengthM
import org.openwebmap.app.core.importer.MAX_FILE_BYTES
import org.openwebmap.app.core.importer.MAX_POINTS
import org.openwebmap.app.core.importer.Shape
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.map.MapController
import org.openwebmap.app.map.fileFeatures
import org.openwebmap.app.ui.AppViewModel.FileOpening

/*
 * An opened GPX, KML or GeoJSON file: what is in it, with length, climb and heights (web:
 * file/FileView.tsx). It is read on the phone, and only drawn: nothing of it is saved or sent
 * before the user asks for that.
 */

/** More rows than this are no list to look through: the others can be tapped on the map. */
private const val MAX_ROWS = 100

/** Most files are read before a dialog about it could be seen. */
private const val READING_SHOWN_AFTER_MS = 400L

@Composable
private fun tooBig(locale: Locale) =
    stringResource(R.string.fileTooBig, (MAX_FILE_BYTES / 1_000_000).toString(), NumberFormat.getIntegerInstance(locale).format(MAX_POINTS))

/** Reading a file that takes a moment, or why it can't be shown: over any panel, as another app can open one. */
@Composable
fun FileOpeningDialog(vm: AppViewModel) {
    val state by vm.fileOpening.collectAsStateWithLifecycle()
    val now = state ?: return
    val shown by produceState(now is FileOpening.Failed, now) {
        if (now == FileOpening.Reading) delay(READING_SHOWN_AFTER_MS)
        value = true
    }
    if (!shown) return
    AlertDialog(
        onDismissRequest = vm::dismissFileOpening,
        text = {
            Text(
                when (now) {
                    FileOpening.Reading -> stringResource(R.string.importReading)
                    is FileOpening.Failed -> when {
                        now.read.tooBig -> tooBig(Locale.forLanguageTag(vm.strings.locale))
                        now.read.damaged -> stringResource(R.string.fileDamaged)
                        else -> stringResource(R.string.fileNothing)
                    }
                },
                Modifier.testTag("fileOpeningText").semantics { liveRegion = LiveRegionMode.Polite },
            )
        },
        confirmButton = {
            TextButton(onClick = vm::dismissFileOpening, Modifier.testTag("fileOpeningClose")) {
                Text(stringResource(if (now == FileOpening.Reading) R.string.cancel else R.string.close))
            }
        },
        modifier = Modifier.testTag("fileOpening"),
    )
}

/** "Open a GPX, KML or GeoJSON file", with the system's file picker, on the saved places' page. */
@Composable
internal fun OpenFileButton(vm: AppViewModel) {
    val context = LocalContext.current
    val open = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isNotEmpty()) vm.openFiles { uris.map { pickedFile(context.applicationContext.contentResolver, it) } }
    }
    Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
        OutlinedButton(
            onClick = {
                try {
                    // these files come with all sorts of types (often application/octet-stream)
                    open.launch(arrayOf("*/*"))
                } catch (_: ActivityNotFoundException) {
                    // (a device without a file picker)
                }
            },
            Modifier.testTag("openFile"),
        ) {
            OwmIcon(R.drawable.ic_route, null, size = 18.dp)
            Text(stringResource(R.string.openFile), Modifier.padding(start = 8.dp))
        }
        Hint(stringResource(R.string.fileHint))
    }
}

/** "2 tracks · 1 area · 5 places" */
@Composable
private fun summaryOf(file: OpenFile): String {
    val tracks = file.drawing.count { it.isTrack }
    val areas = file.drawing.size - tracks
    return listOfNotNull(
        if (tracks > 0) pluralStringResource(R.plurals.fileTracks, tracks, tracks) else null,
        if (areas > 0) pluralStringResource(R.plurals.fileAreas, areas, areas) else null,
        if (file.places.isNotEmpty()) pluralStringResource(R.plurals.timelinePlaces, file.places.size, file.places.size) else null,
    ).joinToString(" · ")
}

/** On the home screen: the way back to the file on the map, and to closing it. */
@Composable
fun FileCard(vm: AppViewModel) {
    val shown by vm.file.collectAsStateWithLifecycle()
    val file = shown?.file ?: return
    Surface(
        Modifier.padding(start = 12.dp, end = 12.dp, top = 8.dp).fillMaxWidth().testTag("fileCard"),
        shape = RoundedCornerShape(16.dp),
        shadowElevation = 4.dp,
        color = MaterialTheme.colorScheme.surface,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier.weight(1f).clickable(role = Role.Button, onClick = vm::showFile).heightIn(min = 56.dp).padding(start = 16.dp, top = 8.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OwmIcon(R.drawable.ic_route, null)
                Column(Modifier.padding(start = 16.dp)) {
                    Text(file.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge)
                    Text(summaryOf(file), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            IconButton(onClick = vm::closeFile) { OwmIcon(R.drawable.ic_close, stringResource(R.string.fileClose)) }
        }
    }
}

/** The opened file on the map, in every view, under the trip. */
@Composable
internal fun FileOnMap(controller: MapController?, vm: AppViewModel) {
    val c = controller ?: return
    val shown by vm.file.collectAsStateWithLifecycle()
    val features by produceState(NO_FILE, shown?.file) {
        val file = shown?.file
        value = if (file == null) NO_FILE else withContext(Dispatchers.Default) { fileFeatures(file) }
    }
    LaunchedEffect(c, features, shown?.shape) { c.setFile(features, shown?.shape) }
}

private val NO_FILE = org.maplibre.geojson.FeatureCollection.fromFeatures(emptyList())

/** What is in the opened file: its tracks with length and heights, its places, what to do with them. */
@Composable
fun FilePanel(vm: AppViewModel) {
    val shown by vm.file.collectAsStateWithLifecycle()
    // (the app can be open twice, in another app's task too: closed in the other one)
    if (shown == null) LaunchedEffect(Unit) { vm.closeFile() }
    val (file, selected) = shown ?: return
    val locale = Locale.forLanguageTag(vm.strings.locale)
    val drawing = file.drawing
    val shape = selected?.let(drawing::getOrNull)
    Column(Modifier.testTag("filePanel")) {
        PanelHeader(file.name, onBack = { vm.back() }, actions = {
            IconButton(onClick = vm::closeFile, Modifier.testTag("fileClose")) { OwmIcon(R.drawable.ic_close, stringResource(R.string.fileClose)) }
        })
        // (not in the list, which drops what is scrolled out of view)
        Box(Modifier.padding(horizontal = 16.dp)) { FileImportStatus(vm) }
        LazyColumn(Modifier.fillMaxWidth().testTag("fileContents")) {
            item(key = "summary") {
                Column(Modifier.padding(horizontal = 16.dp)) {
                    Text(summaryOf(file), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (file.read.tooBig) Text(tooBig(locale), Modifier.padding(top = 8.dp))
                    if (file.read.damaged) Text(stringResource(R.string.fileDamaged), Modifier.padding(top = 8.dp))
                }
            }
            if (shape != null) item(key = "selected") {
                Column(Modifier.testTag("fileSelected")) {
                    if (drawing.size > 1 || (shape.name.isNotEmpty() && shape.name != file.name)) {
                        Text(
                            nameOf(file, shape),
                            Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp).semantics { heading() },
                            style = MaterialTheme.typography.titleMedium,
                        )
                    }
                    if (shape.isTrack) Track(vm, shape, locale)
                }
            }
            if (file.read.items.isNotEmpty()) item(key = "save") {
                Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                    OutlinedButton(onClick = vm::reviewFilePlaces, Modifier.testTag("fileSavePlaces")) {
                        OwmIcon(R.drawable.ic_star, null, size = 18.dp)
                        Text(stringResource(R.string.fileSavePlaces), Modifier.padding(start = 8.dp))
                    }
                }
            }
            if (drawing.size > 1) {
                item(key = "contents") { SectionTitle(stringResource(R.string.fileContents)) }
                itemsIndexed(drawing.take(MAX_ROWS), key = { i, _ -> "shape-$i" }) { i, row ->
                    ShapeRow(nameOf(file, row), row, locale, selected = i == selected) { vm.selectInFile(i) }
                }
                if (drawing.size > MAX_ROWS) item(key = "more") { More(drawing.size - MAX_ROWS) }
            }
            if (file.places.isNotEmpty()) {
                item(key = "places") { SectionTitle(pluralStringResource(R.plurals.timelinePlaces, file.places.size, file.places.size)) }
                itemsIndexed(file.places.take(MAX_ROWS), key = { i, _ -> "place-$i" }) { i, place ->
                    PlaceRow(place, placeIcon(place), onClick = { vm.showFilePlace(i) })
                }
                if (file.places.size > MAX_ROWS) item(key = "morePlaces") { More(file.places.size - MAX_ROWS) }
            }
            item(key = "hint") { Hint(stringResource(R.string.fileHint), Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) }
        }
    }
}

@Composable
private fun Hint(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun More(n: Int) = Hint(stringResource(R.string.fileMore, n.toString()), Modifier.padding(horizontal = 16.dp))

/** The file's name for it, else its number among those of its kind. */
@Composable
private fun nameOf(file: OpenFile, shape: Shape): String =
    if (shape.name.isNotEmpty()) shape.name
    else remember(file, shape) { file.numberOf(shape).toString() }.let { stringResource(if (shape.isTrack) R.string.fileTrackN else R.string.fileAreaN, it) }

@Composable
private fun ShapeRow(name: String, shape: Shape, locale: Locale, selected: Boolean, onSelect: () -> Unit) {
    val length = remember(shape) { lengthM(shape.lines) }
    Surface(color = if (selected) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surface) {
        Row(
            Modifier.fillMaxWidth().selectable(selected, role = Role.Button, onClick = onSelect).heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OwmIcon(if (shape.isTrack) R.drawable.ic_route else R.drawable.ic_map, null)
            Column(Modifier.padding(start = 16.dp)) {
                Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge)
                if (length > 0) {
                    Text(displayDistance(length, locale), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}

private val FOLLOW_MODES = listOf(
    Triple(TravelMode.WALK, R.drawable.ic_walk, R.string.walk),
    Triple(TravelMode.BIKE, R.drawable.ic_bike, R.string.bike),
    Triple(TravelMode.CAR, R.drawable.ic_car, R.string.car),
)

/** The selected track: how long, how high, and following it. */
@Composable
private fun Track(vm: AppViewModel, shape: Shape, locale: Locale) {
    val length = remember(shape) { lengthM(shape.lines) }
    val gaps = shape.lines.size - 1
    val startName = stringResource(R.string.trackStart)
    val endName = stringResource(R.string.trackEnd)
    var tooLong by remember(shape) { mutableStateOf(false) }
    Column(Modifier.padding(horizontal = 16.dp)) {
        Text(displayDistance(length, locale), Modifier.testTag("fileLength"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
        if (gaps > 0) Hint(pluralStringResource(R.plurals.fileGaps, gaps, gaps))
    }
    // (a recording that was stopped at once)
    if (length <= 0) return
    Heights(vm, shape, locale)
    Column(Modifier.padding(horizontal = 16.dp)) {
        Text(stringResource(R.string.fileFollow), Modifier.padding(top = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleSmall)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for ((mode, icon, label) in FOLLOW_MODES) {
                OutlinedButton(
                    onClick = { tooLong = vm.followFile(mode, startName, endName) == TrackResult.TOO_LONG },
                    Modifier.testTag("fileFollow:$mode"),
                ) {
                    OwmIcon(icon, null, size = 18.dp)
                    Text(stringResource(label), Modifier.padding(start = 8.dp))
                }
            }
        }
        if (tooLong) {
            Text(
                stringResource(R.string.trackTooLong, displayDistance(MAX_TRACK_M, locale)),
                Modifier.padding(top = 4.dp).testTag("fileTooLong").semantics { liveRegion = LiveRegionMode.Polite },
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        Hint(stringResource(R.string.fileFollowHint))
    }
}

/** Climb and height profile: with our terrain's heights, or on request (or without those) the file's. */
@Composable
private fun Heights(vm: AppViewModel, shape: Shape, locale: Locale) {
    val all by vm.fileHeights.collectAsStateWithLifecycle()
    LaunchedEffect(shape) { vm.loadFileHeights(shape) }
    val known = all[shape]
    val terrain = known?.terrain
    val own = known?.own
    val loading = known == null || known.load == Load.LOADING
    var wantsOwn by remember(shape) { mutableStateOf(false) }
    val showsOwn = own != null && (wantsOwn || (terrain == null && !loading))
    val shown = if (showsOwn) own else terrain
    if (shown != null) {
        ProfileChart(vm, shown.profile, locale, IdentityKey(shape), shown.starts) { shown.points[it] }
    } else {
        StatusRow(
            stringResource(if (loading) R.string.loading else if (known.load == Load.ERROR) R.string.fileHeightsFailed else R.string.fileHeightsNone),
            loading = loading,
        )
    }
    if (own != null && (terrain != null || loading)) {
        FlowRow(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(!showsOwn, onClick = { wantsOwn = false }, label = { Text(stringResource(R.string.fileHeightsTerrain)) }, modifier = Modifier.testTag("heightsTerrain"))
            FilterChip(showsOwn, onClick = { wantsOwn = true }, label = { Text(stringResource(R.string.fileHeightsFile)) }, modifier = Modifier.testTag("heightsFile"))
        }
    } else if (shown != null) {
        Hint(stringResource(if (showsOwn) R.string.fileHeightsFile else R.string.fileHeightsTerrain), Modifier.padding(horizontal = 16.dp))
    }
    if (known?.load == Load.ERROR) {
        TextButton(onClick = { vm.loadFileHeights(shape) }, Modifier.padding(horizontal = 4.dp).testTag("heightsAgain")) { Text(stringResource(R.string.tryAgain)) }
    }
}
