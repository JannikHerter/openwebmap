package org.openwebmap.app.ui

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.openwebmap.app.R
import org.openwebmap.app.core.model.MAX_SAVED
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
    val nothing = saved.isEmpty() && places.trips.isEmpty() && places.connections.isEmpty()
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
    val geojson = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/geo+json")) { vm.places.value.let { now -> write(it, toGeoJSON(now.saved, now.trips, now.connections)) } }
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
            val (merged, trips, connections) = vm.importPlaces(text)
            val (_, added, updated, skipped) = merged
            // (also those saved already that came with a list)
            val n = added + updated
            message = listOfNotNull(
                when {
                    skipped > 0 -> resources.getString(R.string.importFull, MAX_SAVED.toString(), n.toString(), skipped.toString())
                    n > 0 -> resources.getString(R.string.importedN, n.toString())
                    trips + connections == 0 -> resources.getString(R.string.importNone)
                    else -> null
                },
                if (trips > 0) resources.getString(R.string.pinnedRoutesN, trips.toString()) else null,
                if (connections > 0) resources.getString(R.string.savedConnectionsN, connections.toString()) else null,
            ).joinToString(" ")
        }
    }
    Column(Modifier.padding(horizontal = 16.dp).testTag("dataSettings")) {
        Text(stringResource(R.string.dataHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        TextButton(onClick = { geojson.launch("openwebmap-places-$date.geojson") }, enabled = !nothing, modifier = Modifier.testTag("exportGeoJSON")) {
            Text(stringResource(R.string.exportGeoJSON))
        }
        TextButton(onClick = { gpx.launch("openwebmap-places-$date.gpx") }, enabled = saved.isNotEmpty(), modifier = Modifier.testTag("exportGPX")) {
            Text(stringResource(R.string.exportGPX))
        }
        // (the web app shows a QR code for a phone to scan; the phone shares the link instead)
        TextButton(
            onClick = {
                val link = transferLink(saved, prefs.serverUrl, places.trips, places.connections)
                if (link == null) {
                    message = resources.getString(R.string.transferTooLong)
                } else {
                    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link)
                    context.startActivity(Intent.createChooser(send, null))
                }
            },
            enabled = !nothing && prefs.serverUrl.isNotEmpty(),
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
    if (offer.isEmpty) return
    // what doesn't fit into the saved places stays out
    val skipped = mergePlaces(places.saved, offer.places).skipped
    AlertDialog(
        onDismissRequest = vm::dismissImport,
        title = { Text(stringResource(R.string.transferTitle)) },
        text = {
            Column {
                val n = offer.places.size
                if (n > 0) Text(if (n == 1) stringResource(R.string.transferAskOne) else stringResource(R.string.transferAsk, n.toString()))
                if (skipped > 0) {
                    Text(stringResource(R.string.transferFull, skipped.toString(), MAX_SAVED.toString()), Modifier.padding(top = 8.dp))
                }
                for (p in offer.places.take(5)) Text("• ${p.place.name}", Modifier.padding(top = 4.dp))
                if (n > 5) Text("…", color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (offer.trips.isNotEmpty()) Text(stringResource(R.string.pinnedRoutesN, offer.trips.size.toString()), Modifier.padding(top = 8.dp))
                if (offer.connections.isNotEmpty()) Text(stringResource(R.string.savedConnectionsN, offer.connections.size.toString()), Modifier.padding(top = 8.dp))
            }
        },
        confirmButton = { TextButton(onClick = vm::acceptImport, Modifier.testTag("transferAdd")) { Text(stringResource(R.string.transferAdd)) } },
        dismissButton = { TextButton(onClick = vm::dismissImport) { Text(stringResource(R.string.cancel)) } },
        modifier = Modifier.testTag("importOffer"),
    )
}
