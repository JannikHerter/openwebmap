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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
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
    var requested by remember { mutableStateOf<String?>(null) }
    var address by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(true) }
    LaunchedEffect(requested) {
        loading = true
        address = vm.locationAddress(pin.lngLat, requested)
        loading = false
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
                    loading -> Text(stringResource(R.string.loading))
                    requested != null -> Text(stringResource(R.string.noNearbyAddress))
                    online && server.isNotEmpty() -> TextButton(onClick = { requested = server }) {
                        Text(stringResource(R.string.lookupLocationAddress))
                    }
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
