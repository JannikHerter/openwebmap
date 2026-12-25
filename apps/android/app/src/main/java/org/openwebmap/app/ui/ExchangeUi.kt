package org.openwebmap.app.ui

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.openwebmap.app.R
import org.openwebmap.app.core.model.MAX_LIST_NAME
import org.openwebmap.app.core.model.MAX_NOTE
import org.openwebmap.app.core.model.MAX_SAVED
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.model.listNames
import org.openwebmap.app.core.text.mergePlaces
import org.openwebmap.app.core.text.toGPX
import org.openwebmap.app.core.text.toGeoJSON
import org.openwebmap.app.core.text.transferLink
import java.io.IOException
import java.time.LocalDate

/** Bigger files are no list of saved places: MAX_SAVED of them with long notes stay below (web: the same). */
private const val MAX_IMPORT_BYTES = 20_000_000

/**
 * Settings → "Your data": saved places as a GeoJSON or GPX file, a link that carries them to
 * another device, and importing a file (web: SettingsPanel's `DataSettings`). The system's file
 * picker writes and reads the files; nothing goes through the server.
 */
@Composable
fun DataSettings(vm: AppViewModel) {
    val context = LocalContext.current
    val resources = LocalResources.current
    val scope = rememberCoroutineScope()
    val places by vm.places.collectAsStateWithLifecycle()
    val prefs by vm.screenPrefs.collectAsStateWithLifecycle()
    val saved = places.saved
    var message by rememberSaveable { mutableStateOf<String?>(null) }
    val date = LocalDate.now().toString()

    fun write(uri: Uri?, text: String) {
        if (uri == null) return
        scope.launch {
            val ok = withContext(Dispatchers.IO) {
                try {
                    context.contentResolver.openOutputStream(uri, "wt")?.use { it.write(text.toByteArray()) } != null
                } catch (_: IOException) {
                    false
                } catch (_: SecurityException) {
                    false
                }
            }
            if (!ok) message = resources.getString(R.string.exportFailed)
        }
    }
    val geojson = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/geo+json")) { write(it, toGeoJSON(vm.places.value.saved)) }
    val gpx = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/gpx+xml")) { write(it, toGPX(vm.places.value.saved)) }
    val open = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            val text = withContext(Dispatchers.IO) {
                runCatching {
                    context.contentResolver.openInputStream(uri)?.use { input ->
                        val out = java.io.ByteArrayOutputStream()
                        val buffer = ByteArray(64 * 1024)
                        while (out.size() <= MAX_IMPORT_BYTES) {
                            val n = input.read(buffer)
                            if (n < 0) break
                            out.write(buffer, 0, n)
                        }
                        if (out.size() > MAX_IMPORT_BYTES) "" else out.toByteArray().toString(Charsets.UTF_8)
                    }
                }.getOrNull().orEmpty()
            }
            val (_, added, skipped) = vm.importPlaces(text)
            message = when {
                skipped > 0 -> resources.getString(R.string.importFull, MAX_SAVED.toString(), added.toString(), skipped.toString())
                added > 0 -> resources.getString(R.string.importedN, added.toString())
                else -> resources.getString(R.string.importNone)
            }
        }
    }
    Column(Modifier.padding(horizontal = 16.dp).testTag("dataSettings")) {
        Text(stringResource(R.string.dataHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        TextButton(onClick = { geojson.launch("openwebmap-places-$date.geojson") }, enabled = saved.isNotEmpty(), modifier = Modifier.testTag("exportGeoJSON")) {
            Text(stringResource(R.string.exportGeoJSON))
        }
        TextButton(onClick = { gpx.launch("openwebmap-places-$date.gpx") }, enabled = saved.isNotEmpty(), modifier = Modifier.testTag("exportGPX")) {
            Text(stringResource(R.string.exportGPX))
        }
        // (the web app shows a QR code for a phone to scan; the phone shares the link instead)
        TextButton(
            onClick = {
                val link = transferLink(saved, prefs.serverUrl)
                if (link == null) {
                    message = resources.getString(R.string.transferTooLong)
                } else {
                    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link)
                    context.startActivity(Intent.createChooser(send, null))
                }
            },
            enabled = saved.isNotEmpty() && prefs.serverUrl.isNotEmpty(),
            modifier = Modifier.testTag("transferSend"),
        ) {
            Text(stringResource(R.string.transferSend))
        }
        TextButton(
            onClick = {
                // GPX and KML files come with all sorts of types (often application/octet-stream):
                // any file, and what isn't places says so
                try {
                    open.launch(arrayOf("*/*"))
                } catch (_: ActivityNotFoundException) {
                    message = resources.getString(R.string.importNone)
                }
            },
            modifier = Modifier.testTag("importPlaces"),
        ) {
            Text(stringResource(R.string.importPlaces))
        }
        if (saved.isEmpty()) Text(stringResource(R.string.noSavedPlaces), color = MaterialTheme.colorScheme.onSurfaceVariant)
        message?.let { Text(it, Modifier.testTag("dataMessage"), style = MaterialTheme.typography.bodyMedium) }
    }
}

/** "Add these places?" for a transfer link (web: `TransferImport`). */
@Composable
fun ImportOfferDialog(vm: AppViewModel) {
    val offer by vm.importOffer.collectAsStateWithLifecycle()
    val places by vm.places.collectAsStateWithLifecycle()
    if (offer.isEmpty()) return
    // what doesn't fit into the saved places stays out
    val skipped = mergePlaces(places.saved, offer).skipped
    AlertDialog(
        onDismissRequest = vm::dismissImport,
        title = { Text(stringResource(R.string.transferTitle)) },
        text = {
            Column {
                Text(if (offer.size == 1) stringResource(R.string.transferAskOne) else stringResource(R.string.transferAsk, offer.size.toString()))
                if (skipped > 0) {
                    Text(stringResource(R.string.transferFull, skipped.toString(), MAX_SAVED.toString()), Modifier.padding(top = 8.dp))
                }
                for (p in offer.take(5)) Text("• ${p.place.name}", Modifier.padding(top = 4.dp))
                if (offer.size > 5) Text("…", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        },
        confirmButton = { TextButton(onClick = vm::acceptImport, Modifier.testTag("transferAdd")) { Text(stringResource(R.string.transferAdd)) } },
        dismissButton = { TextButton(onClick = vm::dismissImport) { Text(stringResource(R.string.cancel)) } },
        modifier = Modifier.testTag("importOffer"),
    )
}

/**
 * The list and private note of a saved place, on its card (web: `SavedDetails`). Kept as typed
 * (after a short pause), so nothing is lost when the card is closed.
 */
@Composable
fun SavedDetails(vm: AppViewModel, place: Place, entry: SavedPlace, saved: List<SavedPlace>) {
    var list by rememberSaveable(place.id) { mutableStateOf(entry.list.orEmpty()) }
    var note by rememberSaveable(place.id) { mutableStateOf(entry.note.orEmpty()) }
    val focus = LocalFocusManager.current
    // what was typed in the last moment before the card closed
    val current by rememberUpdatedState(entry)
    DisposableEffect(place.id) {
        onDispose {
            val l = list.takeIf { it != current.list.orEmpty() }
            val n = note.takeIf { it != current.note.orEmpty() }
            if (l != null || n != null) vm.setSavedDetails(place.id, note = n, list = l)
        }
    }
    LaunchedEffect(place.id, list) {
        if (list == entry.list.orEmpty()) return@LaunchedEffect
        delay(600)
        vm.setSavedDetails(place.id, list = list)
    }
    LaunchedEffect(place.id, note) {
        if (note == entry.note.orEmpty()) return@LaunchedEffect
        delay(600)
        vm.setSavedDetails(place.id, note = note)
    }
    // folded into one row until used: two empty fields made the card look like a form to fill in
    var open by rememberSaveable(place.id) { mutableStateOf(list.isNotEmpty() || note.isNotEmpty()) }
    if (!open) {
        TextButton(onClick = { open = true }, Modifier.padding(horizontal = 8.dp).testTag("addDetails")) {
            OwmIcon(R.drawable.ic_edit, null, size = 18.dp)
            Text(stringResource(R.string.addListOrNote), Modifier.padding(start = 8.dp))
        }
        return
    }
    Column(Modifier.padding(horizontal = 16.dp).fillMaxWidth()) {
        OutlinedTextField(
            value = list,
            onValueChange = { list = it.take(MAX_LIST_NAME) },
            label = { Text(stringResource(R.string.placeList)) },
            placeholder = { Text(stringResource(R.string.placeListNone)) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { focus.clearFocus() }),
            modifier = Modifier.fillMaxWidth().testTag("placeList"),
        )
        // the lists there are already, one tap each (web: the field's datalist)
        val others = listNames(saved).filter { it != list.trim() }
        if (others.isNotEmpty()) {
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (name in others) SuggestionChip(onClick = { list = name }, label = { Text(name) })
            }
        }
        OutlinedTextField(
            value = note,
            onValueChange = { note = it.take(MAX_NOTE) },
            label = { Text(stringResource(R.string.placeNote)) },
            placeholder = { Text(stringResource(R.string.placeNoteHint)) },
            minLines = 2,
            modifier = Modifier.fillMaxWidth().padding(top = 4.dp).testTag("placeNote"),
        )
    }
}
