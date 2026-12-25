package org.openwebmap.app.ui

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.withResumed
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.openwebmap.app.R
import org.openwebmap.app.speech.Heard
import org.openwebmap.app.speech.SpeechInput
import org.openwebmap.app.speech.SpeechSupport
import java.util.Locale

/** A search field that can be spoken into: its microphone, and what the field and the line below it say. */
@Stable
internal class VoiceSearch(
    private val input: SpeechInput,
    private val scope: CoroutineScope,
    private val lifecycle: Lifecycle,
    private val ask: () -> Unit,
    private val onWords: (String) -> Unit,
    private val onDone: (String) -> Unit,
) {
    enum class Phase { OFF, STARTING, LISTENING }
    enum class Problem { REFUSED, NOTHING, FAILED }

    /** What the phone can listen in; null: no microphone in the field. */
    private var language by mutableStateOf<String?>(null)
    var phase by mutableStateOf(Phase.OFF)
        private set
    var problem by mutableStateOf<Problem?>(null)
        private set
    private var heard = ""
    private var job: Job? = null

    val available get() = language != null
    val active get() = phase != Phase.OFF

    /** Asked whenever the field appears or the app comes back: a language may have been installed meanwhile. */
    fun check(wanted: Locale) {
        scope.launch { language = (input.supportFor(wanted) as? SpeechSupport.Ready)?.language }
    }

    /** A tap on the microphone. Android asks for the permission at the first one. */
    fun start() {
        problem = null
        ask()
    }

    fun onPermission(granted: Boolean) {
        val spoken = language ?: return
        if (!granted) {
            problem = Problem.REFUSED
            return
        }
        cancel()
        heard = ""
        phase = Phase.STARTING
        job = scope.launch {
            // the permission's dialog may still be closing, and only an app on the screen may listen
            lifecycle.withResumed {}
            input.listen(spoken).collect { now ->
                when (now) {
                    Heard.Ready -> phase = Phase.LISTENING
                    is Heard.Words -> {
                        heard = now.text
                        if (now.final) end { onDone(now.text) } else onWords(now.text)
                    }
                    Heard.Nothing -> end { if (heard.isEmpty()) problem = Problem.NOTHING else onDone(heard) }
                    Heard.Failed -> end { problem = Problem.FAILED }
                }
            }
            phase = Phase.OFF
        }
    }

    private fun end(then: () -> Unit) {
        phase = Phase.OFF
        then()
    }

    /** The user is done speaking: what was understood so far counts. */
    fun finish() {
        val words = heard
        cancel()
        if (words.isNotEmpty()) onDone(words)
    }

    /** The user types, leaves or clears the field: the microphone closes. */
    fun cancel() {
        job?.cancel()
        job = null
        phase = Phase.OFF
        problem = null
    }
}

/** `onWords`: the text as it grows while someone speaks. `onDone`: the whole of it, to search for. */
@Composable
internal fun rememberVoiceSearch(input: SpeechInput, onWords: (String) -> Unit, onDone: (String) -> Unit): VoiceSearch {
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val words by rememberUpdatedState(onWords)
    val done by rememberUpdatedState(onDone)
    lateinit var voice: VoiceSearch
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        // (the keyboard would cover the results, which come while one speaks)
        if (granted) focus.clearFocus()
        voice.onPermission(granted)
    }
    voice = remember(input, lifecycle) {
        VoiceSearch(input, scope, lifecycle, { permission.launch(Manifest.permission.RECORD_AUDIO) }, { words(it) }, { done(it) })
    }
    val language = LocalConfiguration.current.locales[0]
    LifecycleResumeEffect(voice, language) {
        voice.check(language)
        onPauseOrDispose { voice.cancel() }
    }
    return voice
}

/** The microphone in a search field, or the stop button while it listens. */
@Composable
internal fun VoiceButton(voice: VoiceSearch) {
    if (voice.active) {
        FilledIconButton(onClick = voice::finish, Modifier.testTag("speakStop")) {
            if (voice.phase == VoiceSearch.Phase.STARTING) {
                val label = stringResource(R.string.speakStop)
                CircularProgressIndicator(
                    Modifier.size(20.dp).semantics { contentDescription = label },
                    color = MaterialTheme.colorScheme.onPrimary,
                    strokeWidth = 2.dp,
                )
            } else {
                OwmIcon(R.drawable.ic_stop, stringResource(R.string.speakStop), size = 18.dp)
            }
        }
    } else if (voice.available) {
        IconButton(onClick = voice::start, Modifier.testTag("speakStart")) { OwmIcon(R.drawable.ic_mic, stringResource(R.string.speakSearch)) }
    }
}

/** Why nothing was written. The field stays as it is: typing works as ever. */
@Composable
internal fun VoiceProblem(voice: VoiceSearch) {
    val problem = voice.problem ?: return
    val context = LocalContext.current
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            stringResource(
                when (problem) {
                    VoiceSearch.Problem.REFUSED -> R.string.speakRefused
                    VoiceSearch.Problem.NOTHING -> R.string.speakNothing
                    VoiceSearch.Problem.FAILED -> R.string.speakFailed
                },
            ),
            Modifier.weight(1f).padding(vertical = 8.dp).semantics { liveRegion = LiveRegionMode.Polite }.testTag("speakProblem"),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (problem == VoiceSearch.Problem.REFUSED) {
            // (refused twice, Android asks no more: only its settings can allow it)
            TextButton(
                onClick = {
                    runCatching {
                        context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
                    }
                },
            ) { Text(stringResource(R.string.openAppSettings)) }
        }
    }
}

/**
 * Why there is no microphone in the search, where the phone only lacks the language: downloaded by
 * Android, after a yes that names what it is.
 */
@Composable
internal fun SpeechSetting(vm: AppViewModel) {
    val locale = LocalConfiguration.current.locales[0]
    val scope = rememberCoroutineScope()
    var support by remember { mutableStateOf<SpeechSupport>(SpeechSupport.None) }
    var asked by remember { mutableStateOf<String?>(null) }
    var open by rememberSaveable { mutableStateOf(false) }
    LifecycleResumeEffect(locale) {
        val check = scope.launch {
            support = vm.speech.supportFor(locale)
            // (Google's recogniser asks once more, on a screen of its own: a "no" there counts)
            asked = null
        }
        onPauseOrDispose { check.cancel() }
    }
    val language = when (val now = support) {
        is SpeechSupport.Downloadable -> now.language
        is SpeechSupport.Downloading -> now.language
        else -> return
    }
    val name = Locale.forLanguageTag(language).getDisplayName(locale)
    val loading = support is SpeechSupport.Downloading || asked == language
    Column(
        Modifier.fillMaxWidth().clickable(enabled = !loading, role = Role.Button) { open = true }
            .heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 6.dp).testTag("speechSetting"),
    ) {
        Text(stringResource(R.string.speakSearch))
        Text(
            stringResource(if (loading) R.string.speakDownloading else R.string.speakMissing, name),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    if (open) {
        AlertDialog(
            onDismissRequest = { open = false },
            title = { Text(stringResource(R.string.speakSearch)) },
            text = { Text(stringResource(R.string.speakDownloadAsk, name)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        open = false
                        asked = language
                        vm.downloadSpeech(language)
                    },
                    modifier = Modifier.testTag("speechDownload"),
                ) { Text(stringResource(R.string.offlineDownload)) }
            },
            dismissButton = { TextButton(onClick = { open = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}
