package org.openwebmap.app.ui

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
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

/**
 * Settings → "Your data": saved places as a GeoJSON or GPX file, a link that carries them to
 * another device, and importing files (web: SettingsPanel's `DataSettings`). The system's file
 * picker writes and reads the files; nothing goes through the server.
 */
@Composable
fun DataSettings(vm: AppViewModel) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val places by vm.places.collectAsStateWithLifecycle()
    val prefs by vm.screenPrefs.collectAsStateWithLifecycle()
    val saved = places.saved
    var message by rememberSaveable { mutableStateOf<Int?>(null) }
    var report by remember { mutableIntStateOf(0) }
    var reportAtExport by remember { mutableIntStateOf(0) }
    val date = LocalDate.now().toString()

    fun showMessage(@StringRes id: Int) {
        message = id
        // A second attempt can fail the same way after the user has scrolled away.
        report++
    }

    @Composable
    fun Feedback(@StringRes id: Int) {
        if (message != id) return
        val warning = remember { BringIntoViewRequester() }
        Text(
            stringResource(id),
            Modifier.testTag("dataMessage").bringIntoViewRequester(warning).semantics { liveRegion = LiveRegionMode.Polite },
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.error,
        )
        if (report > 0) LaunchedEffect(report) { warning.bringIntoView() }
    }

    fun export(picker: ActivityResultLauncher<String>, extension: String) {
        reportAtExport = report
        picker.launch("openwebmap-places-$date.$extension")
    }

    fun write(uri: Uri?, text: String) {
        if (uri == null) return
        scope.launch {
            // A different export may have failed while the picker covered Settings.
            if (message == R.string.exportFailed && report == reportAtExport) message = null
            val ok = withContext(Dispatchers.IO) {
                try {
                    context.contentResolver.openOutputStream(uri, "wt")?.use { it.write(text.toByteArray()) } != null
                } catch (_: IOException) {
                    false
                } catch (_: SecurityException) {
                    false
                }
            }
            if (!ok) showMessage(R.string.exportFailed)
        }
    }
    val geojson = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/geo+json")) { write(it, toGeoJSON(vm.places.value.saved)) }
    val gpx = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/gpx+xml")) { write(it, toGPX(vm.places.value.saved)) }
    val open = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isNotEmpty()) vm.importFiles { uris.map { pickedFile(context.applicationContext.contentResolver, it) } }
    }
    Column(Modifier.padding(horizontal = 16.dp).testTag("dataSettings")) {
        Text(stringResource(R.string.dataHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        TextButton(onClick = { export(geojson, "geojson") }, enabled = saved.isNotEmpty(), modifier = Modifier.testTag("exportGeoJSON")) {
            Text(stringResource(R.string.exportGeoJSON))
        }
        TextButton(onClick = { export(gpx, "gpx") }, enabled = saved.isNotEmpty(), modifier = Modifier.testTag("exportGPX")) {
            Text(stringResource(R.string.exportGPX))
        }
        Feedback(R.string.exportFailed)
        // (the web app shows a QR code for a phone to scan; the phone shares the link instead)
        TextButton(
            onClick = {
                val link = transferLink(saved, prefs.serverUrl)
                if (link == null) {
                    showMessage(R.string.transferTooLong)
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
        Feedback(R.string.transferTooLong)
        TextButton(
            onClick = {
                message = null
                vm.closeImport()
                // GPX and KML files come with all sorts of types (often application/octet-stream):
                // any file, and what isn't places says so
                try {
                    open.launch(arrayOf("*/*"))
                } catch (_: ActivityNotFoundException) {
                    showMessage(R.string.importNone)
                }
            },
            modifier = Modifier.testTag("importPlaces"),
        ) {
            Text(stringResource(R.string.importPlaces))
        }
        Feedback(R.string.importNone)
        Text(stringResource(R.string.importHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        FileImportStatus(vm)
        if (saved.isEmpty()) Text(stringResource(R.string.noSavedPlaces), color = MaterialTheme.colorScheme.onSurfaceVariant)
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
