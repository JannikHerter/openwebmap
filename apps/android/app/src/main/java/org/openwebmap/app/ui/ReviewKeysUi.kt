package org.openwebmap.app.ui

import android.content.ActivityNotFoundException
import android.content.Context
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
import androidx.compose.runtime.produceState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.openwebmap.app.R
import org.openwebmap.app.data.OwnKeys
import java.time.LocalDate

/** A backup is some hundred bytes a key. */
private const val MAX_KEY_FILE = 100_000

/**
 * Settings → "Your reviews": the key that signs them, as a file (web: ReviewKeySettings). Not in
 * the export of the saved places: people pass that one on, and whoever has the key can write and
 * delete as its owner.
 */
@Composable
fun ReviewKeySettings(vm: AppViewModel) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var asking by rememberSaveable { mutableStateOf(false) }
    var message by rememberSaveable { mutableStateOf<Int?>(null) }
    // (again after a key was restored)
    val own by produceState(OwnKeys(), message) { value = vm.ownReviewKeys() }

    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        if (uri != null) scope.launch { message = if (writeText(context, uri, vm.reviewKeyBackup())) null else R.string.exportFailed }
    }
    val open = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) scope.launch { message = vm.restoreReviewKeys(readText(context, uri)) }
    }
    Column(Modifier.padding(horizontal = 16.dp).testTag("reviewKeySettings")) {
        Text(stringResource(R.string.reviewKeyHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (own.bound) {
            Text(
                stringResource(R.string.reviewKeyBound),
                Modifier.padding(top = 4.dp).testTag("reviewKeyBound"),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        TextButton(onClick = { asking = true }, enabled = own.canBackUp, modifier = Modifier.testTag("reviewKeyBackUp")) {
            Text(stringResource(R.string.reviewKeyBackUp))
        }
        TextButton(
            onClick = {
                // any file: some file managers don't know JSON, and what isn't a key says so
                try {
                    open.launch(arrayOf("*/*"))
                } catch (_: ActivityNotFoundException) {
                    message = R.string.reviewKeyInvalid
                }
            },
            modifier = Modifier.testTag("reviewKeyRestore"),
        ) {
            Text(stringResource(R.string.reviewKeyRestore))
        }
        message?.let { Text(stringResource(it), Modifier.testTag("reviewKeyMessage"), style = MaterialTheme.typography.bodyMedium) }
    }
    if (asking) {
        AlertDialog(
            onDismissRequest = { asking = false },
            title = { Text(stringResource(R.string.reviewKeyBackUp)) },
            text = { Text(stringResource(R.string.reviewKeyWarning)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        asking = false
                        try {
                            save.launch("openwebmap-review-key-${LocalDate.now()}.json")
                        } catch (_: ActivityNotFoundException) {
                            message = R.string.exportFailed
                        }
                    },
                    modifier = Modifier.testTag("reviewKeySave"),
                ) { Text(stringResource(R.string.reviewKeySave)) }
            },
            dismissButton = { TextButton(onClick = { asking = false }) { Text(stringResource(R.string.cancel)) } },
            modifier = Modifier.testTag("reviewKeyWarning"),
        )
    }
}

private suspend fun writeText(context: Context, uri: Uri, text: String?): Boolean = withContext(Dispatchers.IO) {
    text != null && runCatching { context.contentResolver.openOutputStream(uri, "wt")?.use { it.write(text.toByteArray()) } != null }.getOrDefault(false)
}

/** The file's text; empty when it is too big to be a key or can't be read. */
private suspend fun readText(context: Context, uri: Uri): String = withContext(Dispatchers.IO) {
    runCatching {
        context.contentResolver.openInputStream(uri)?.use { input ->
            val buffer = ByteArray(MAX_KEY_FILE)
            var size = 0
            while (size < buffer.size) {
                val n = input.read(buffer, size, buffer.size - size)
                if (n < 0) break
                size += n
            }
            if (size == buffer.size) "" else String(buffer, 0, size, Charsets.UTF_8)
        }
    }.getOrNull().orEmpty()
}
