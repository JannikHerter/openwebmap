package org.openwebmap.app.ui

import android.content.Intent
import android.provider.Settings
import android.speech.tts.Voice
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.openwebmap.app.R
import org.openwebmap.app.data.AndroidStrings
import org.openwebmap.app.nav.TtsVoice
import org.openwebmap.app.nav.chosenVoice
import java.util.Locale

@Composable
internal fun GuidanceVoiceSetting(preferred: String?, onChoose: (String?) -> Unit) {
    val context = LocalContext.current
    val tag = AndroidStrings(context).locale
    val language = Locale.forLanguageTag(tag).displayLanguage
    var open by rememberSaveable { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button) { open = true }
            .heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(stringResource(R.string.guidanceVoice))
            Text(
                "$language · ${preferred ?: stringResource(R.string.voiceAutomatic)}",
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        OwmIcon(R.drawable.ic_chevron_right, null, size = 20.dp)
    }
    if (!open) return

    // A separate client so testing a voice never changes mute or stops a navigation session.
    val current by rememberUpdatedState(preferred)
    val preview = remember(context, tag) { TtsVoice(context, { tag }) { current } }
    LifecycleResumeEffect(preview) {
        preview.loadVoices()
        onPauseOrDispose { preview.release() }
    }
    val voices by preview.choices.collectAsStateWithLifecycle()
    val failed by preview.unavailable.collectAsStateWithLifecycle()
    val sample = stringResource(R.string.voiceSample)
    VoiceDialog(
        language, voices, preferred, failed,
        onChoose = { preview.stop(); onChoose(it) },
        onTest = { preview.speak(sample, interrupt = true) },
        onClose = { open = false },
    )
}

@Composable
internal fun VoiceDialog(
    language: String,
    voices: List<Voice>?,
    preferred: String?,
    failed: Boolean,
    onChoose: (String?) -> Unit,
    onTest: () -> Unit,
    onClose: () -> Unit,
) {
    val context = LocalContext.current
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(stringResource(R.string.guidanceVoice)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(stringResource(R.string.voiceLanguage, language))
                when {
                    voices == null -> Text(stringResource(R.string.loading))
                    voices.isEmpty() -> {
                        Text(stringResource(R.string.noLocalVoice), Modifier.padding(top = 12.dp))
                        TextButton(onClick = {
                            // Some devices have no direct shortcut to the speech settings.
                            runCatching { context.startActivity(Intent("com.android.settings.TTS_SETTINGS")) }
                                .recoverCatching { context.startActivity(Intent(Settings.ACTION_SETTINGS)) }
                        }) { Text(stringResource(R.string.voiceSettings)) }
                    }
                    else -> {
                        val chosen = voices.chosenVoice(preferred)
                        val automatic = preferred == null || chosen?.name != preferred
                        if (preferred != null && automatic) Text(stringResource(R.string.voiceFallback))
                        if (failed) Text(stringResource(R.string.voiceFailed), color = MaterialTheme.colorScheme.error)
                        Column(Modifier.selectableGroup()) {
                            VoiceOption(stringResource(R.string.voiceAutomatic), voices.first().name, automatic) { onChoose(null) }
                            for (voice in voices) {
                                VoiceOption(voice.locale.displayName, voice.name, voice.name == preferred) { onChoose(voice.name) }
                            }
                        }
                    }
                }
            }
        },
        dismissButton = {
            if (!voices.isNullOrEmpty()) {
                TextButton(onClick = onTest) { Text(stringResource(R.string.voiceTest)) }
            }
        },
        confirmButton = { TextButton(onClick = onClose) { Text(stringResource(R.string.done)) } },
    )
}

@Composable
private fun VoiceOption(label: String, name: String, selected: Boolean, onChoose: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().selectable(selected, role = Role.RadioButton, onClick = onChoose).heightIn(min = 56.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected, onClick = null)
        Column(Modifier.padding(start = 12.dp, top = 6.dp, bottom = 6.dp)) {
            Text(label, style = MaterialTheme.typography.bodyLarge)
            Text(name, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
