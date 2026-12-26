package org.openwebmap.app.ui

import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import org.openwebmap.app.R
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.placeShareText
import java.util.Locale

/** A snapshot, separate from the place card's history, media and other network requests. */
@Composable
internal fun LocationDialog(vm: AppViewModel, pin: Place, server: String, online: Boolean, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val share by vm.liveShare.collectAsStateWithLifecycle()
    var live by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    var address by remember { mutableStateOf<String?>(null) }
    var lookup by remember { mutableStateOf(Load.LOADING) }
    LaunchedEffect(pin) {
        address = vm.locationAddress(pin.lngLat)
        lookup = Load.IDLE
    }
    LaunchedEffect(share?.running) { if (live && share?.running == true) onDismiss() }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(if (live) R.string.liveShare else R.string.myLocation)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (live) {
                    LiveShareSettings(vm)
                    return@Column
                }
                SelectionContainer {
                    Text("%.6f, %.6f".format(Locale.ROOT, pin.lngLat.lat, pin.lngLat.lon), style = MaterialTheme.typography.titleMedium)
                }
                when {
                    address != null -> Text(stringResource(R.string.nearbyAddress, address.orEmpty()))
                    lookup == Load.LOADING -> Text(stringResource(R.string.loading))
                    lookup == Load.ERROR -> Text(stringResource(R.string.noNearbyAddress))
                }
                if (address == null && lookup != Load.LOADING && online && server.isNotEmpty()) {
                    TextButton(onClick = {
                        lookup = Load.LOADING
                        scope.launch {
                            address = vm.locationAddress(pin.lngLat, server)
                            lookup = if (address == null) Load.ERROR else Load.DONE
                        }
                    }) { Text(stringResource(R.string.lookupLocationAddress)) }
                }
                Button(
                    onClick = {
                        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, placeShareText(server, pin))
                        context.startActivity(Intent.createChooser(send, null))
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    OwmIcon(R.drawable.ic_share, null, size = 18.dp)
                    Text(stringResource(R.string.shareLocationOnce), Modifier.padding(start = 8.dp))
                }
                OutlinedButton(
                    onClick = {
                        onDismiss()
                        vm.parkHere(pin.lngLat)
                    },
                    modifier = Modifier.fillMaxWidth().testTag("parkedHere"),
                ) {
                    OwmIcon(R.drawable.ic_parking, null, size = 18.dp)
                    Text(stringResource(R.string.parkedHere), Modifier.padding(start = 8.dp))
                }
                if (server.isNotEmpty() && share?.running != true) {
                    OutlinedButton(onClick = { live = true }, modifier = Modifier.fillMaxWidth()) {
                        Text(stringResource(R.string.liveShare))
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.close)) } },
    )
}
