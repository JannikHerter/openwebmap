package org.openwebmap.app.ui

import android.content.Context
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import org.openwebmap.app.R
import org.openwebmap.app.core.api.PlaceContact
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.place.pronunciation
import java.util.Locale

@Composable
internal fun PronunciationAction(
    place: Place,
    contact: PlaceContact?,
    uiLocale: Locale,
    speak: suspend (Context, Locale, String) -> Boolean = ::speakPlace,
) {
    val words = remember(place, contact) { pronunciation(place, contact) } ?: return
    var open by remember(place.id) { mutableStateOf(false) }
    val title = stringResource(R.string.placePronunciation, words.locale.getDisplayLanguage(uiLocale))
    IconButton(onClick = { open = true }) {
        OwmIcon(R.drawable.ic_volume, title, tint = MaterialTheme.colorScheme.primary)
    }
    if (!open) return

    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { open = false }
    val context = LocalContext.current
    var playing by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(playing) {
        val text = playing ?: return@LaunchedEffect
        failed = !speak(context, words.locale, text)
        playing = null
    }
    AlertDialog(
        onDismissRequest = { open = false },
        title = { Text(title) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                for ((label, text) in listOf(R.string.playPlaceName to words.name, R.string.playPlaceAddress to words.address)) {
                    if (text == null) continue
                    val active = playing == text
                    Row(
                        Modifier.fillMaxWidth().clickable(role = Role.Button) {
                            failed = false
                            playing = if (active) null else text
                        }.padding(vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        OwmIcon(if (active) R.drawable.ic_volume_off else R.drawable.ic_play, null, tint = MaterialTheme.colorScheme.primary)
                        Column(Modifier.padding(start = 16.dp)) {
                            Text(
                                stringResource(if (active) R.string.stopPronunciation else label),
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.primary,
                            )
                            Text(text, style = MaterialTheme.typography.titleLarge)
                        }
                    }
                }
                if (failed) Text(stringResource(R.string.placeVoiceError), color = MaterialTheme.colorScheme.error)
            }
        },
        confirmButton = { TextButton(onClick = { open = false }) { Text(stringResource(R.string.close)) } },
    )
}
