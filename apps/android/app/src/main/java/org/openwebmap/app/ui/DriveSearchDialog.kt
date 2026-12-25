package org.openwebmap.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import kotlinx.coroutines.CancellationException
import org.openwebmap.app.R
import org.openwebmap.app.core.api.AlongPlace
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.StopPreview
import org.openwebmap.app.core.api.tooManyRequests
import java.util.Locale
import kotlin.math.roundToInt

/** Search only on submit. Editing, dismissing or driving off disposes the results and their requests. */
@Composable
internal fun DriveSearchDialog(vm: AppViewModel, trip: NavState, server: String, onDismiss: () -> Unit) {
    Dialog(onDismissRequest = onDismiss) {
        var text by remember { mutableStateOf("") }
        var search by remember { mutableStateOf<StopSearch?>(null) }
        val focus = LocalFocusManager.current
        fun submit() {
            if (text.isBlank()) return
            focus.clearFocus()
            search = StopSearch(text.trim(), trip)
        }
        val voice = rememberVoiceSearch(vm.speech, onWords = { text = it; search = null }) {
            text = it
            submit()
        }
        Surface(shape = MaterialTheme.shapes.extraLarge) {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.searchAlongDrive), Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    TextButton(onClick = onDismiss, Modifier.testTag("cancelStopSearch")) { Text(stringResource(R.string.cancel)) }
                }
                OutlinedTextField(
                    value = text,
                    onValueChange = { voice.cancel(); text = it; search = null },
                    modifier = Modifier.fillMaxWidth().testTag("stopQuery"),
                    placeholder = {
                        Text(stringResource(if (voice.phase == VoiceSearch.Phase.LISTENING) R.string.speakNow else R.string.searchPlaceholder))
                    },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { submit() }),
                    trailingIcon = {
                        if (voice.active || text.isEmpty() && voice.available) VoiceButton(voice)
                        else IconButton(onClick = ::submit, enabled = text.isNotBlank()) {
                            OwmIcon(R.drawable.ic_search, stringResource(R.string.search))
                        }
                    },
                )
                VoiceProblem(voice)
                search?.let { request ->
                    key(request) { StopResults(vm, request, server, onDismiss) }
                }
            }
        }
    }
}

private class StopSearch(val query: String, val trip: NavState)

@Composable
private fun StopResults(vm: AppViewModel, request: StopSearch, server: String, onDismiss: () -> Unit) {
    var hits by remember { mutableStateOf<List<AlongPlace>?>(null) }
    var failed by remember { mutableStateOf<Exception?>(null) }
    LaunchedEffect(Unit) {
        try {
            hits = vm.findStops(request.trip, request.query, server)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            failed = e
        }
    }
    val places = hits
    val failure = failed
    when {
        failure != null -> Text(stringResource(if (failure.tooManyRequests) R.string.tooManyRequests else R.string.searchError))
        places == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
        places.isEmpty() -> Text(stringResource(R.string.nothingAlong))
        else -> places.forEachIndexed { index, hit ->
            var plan by remember { mutableStateOf<StopPreview?>(null) }
            var loading by remember { mutableStateOf(true) }
            LaunchedEffect(Unit) {
                plan = vm.previewStop(hit, request.trip.route, server)
                loading = false
            }
            HorizontalDivider()
            Text(hit.place.name, style = MaterialTheme.typography.titleMedium)
            hit.place.address?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
            val distance = hit.alongM - checkNotNull(request.trip.progress).snap.alongM
            Text(stringResource(R.string.alongAt, displayDistance(distance, Locale.forLanguageTag(vm.strings.locale))))
            val preview = plan
            if (preview?.route?.timeRestricted == true) Text(stringResource(R.string.routeTimeRestricted))
            else if (preview?.route?.passesClosure == true) Text(stringResource(R.string.routePassesClosure))
            when {
                loading -> LinearProgressIndicator(Modifier.fillMaxWidth())
                preview == null -> Text(stringResource(R.string.noRoute))
                else -> Row(verticalAlignment = Alignment.CenterVertically) {
                    val minutes = (preview.addedS / 60).roundToInt()
                    Text(
                        stringResource(R.string.minutesShort, if (minutes >= 0) "+$minutes" else "$minutes"),
                        Modifier.weight(1f).testTag("stopDetour-$index"),
                        style = MaterialTheme.typography.titleMedium,
                    )
                    Button(
                        onClick = { if (vm.acceptStop(preview, server)) onDismiss() else plan = null },
                        modifier = Modifier.testTag("addDriveStop-$index"),
                    ) { Text(stringResource(R.string.addStop)) }
                }
            }
        }
    }
}
