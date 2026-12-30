package org.openwebmap.app.ui

import android.content.Intent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.openwebmap.app.R
import org.openwebmap.app.data.Places
import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.text.LONG_LINK
import org.openwebmap.app.core.text.MAX_SHARED_PLACES
import org.openwebmap.app.core.text.SharedList
import org.openwebmap.app.core.text.placeKey
import org.openwebmap.app.core.text.shareablePlaces
import org.openwebmap.app.core.text.sharedListLink
import org.openwebmap.app.core.text.withSavedCopy

/**
 * A list someone shared by link (web: place/SharedList.tsx `SharedListSection`): its places
 * (a tap opens one: the user's own saved place, if it is saved), "Save a copy", and why a
 * damaged link shows nothing. Its places are dots on the map while it is open.
 */
@Composable
fun SharedListPanel(vm: AppViewModel, saved: Places) {
    val opened by vm.sharedList.collectAsStateWithLifecycle()
    val resources = LocalResources.current
    // (for the list it was said of: another one may be opened)
    var message by remember { mutableStateOf<Pair<SharedList, String>?>(null) }
    val list = opened?.list
    Column(Modifier.testTag("sharedListPanel")) {
        // (back closes the list: the panel is all there is of it)
        PanelHeader(stringResource(R.string.sharedList), onBack = { vm.back() })
        if (list == null) {
            StatusRow(stringResource(R.string.sharedListInvalid))
            return@Column
        }
        val keys = saved.saved.map { placeKey(it.place) }.toSet()
        val isSaved = { p: SavedPlace -> placeKey(p.place) in keys }
        val name = stringResource(R.string.sharedList)
        val news = remember(saved.saved, list, name) {
            // (with places that don't fit, the button says so)
            withSavedCopy(saved.saved, list, name).let { it.saved !== saved.saved || it.skipped > 0 }
        }
        val n = list.places.size
        Column(Modifier.padding(horizontal = 16.dp)) {
            if (list.name.isNotEmpty()) Text(list.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            Text(
                (if (n == 1) stringResource(R.string.sharedListOnePlace) else stringResource(R.string.sharedListPlaces, n.toString())) +
                    " · " + stringResource(R.string.sharedListHint),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Button(
                onClick = {
                    val copy = vm.saveSharedCopy(resources.getString(R.string.sharedList)) ?: return@Button
                    message = list to (
                        if (copy.skipped > 0) resources.getString(R.string.sharedListFull, copy.added.toString(), copy.skipped.toString())
                        else resources.getString(R.string.sharedListSaved, copy.name, copy.added.toString())
                        )
                },
                enabled = news,
                modifier = Modifier.padding(top = 8.dp).testTag("sharedListSave"),
            ) {
                OwmIcon(R.drawable.ic_star, null, size = 18.dp)
                Text(stringResource(R.string.sharedListSave), Modifier.padding(start = 8.dp))
            }
            message?.takeIf { it.first === list }?.let { (_, text) ->
                Text(
                    text,
                    Modifier.padding(top = 4.dp).testTag("sharedListMessage").semantics { liveRegion = LiveRegionMode.Polite },
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }
        LazyColumn(Modifier.testTag("sharedListPlaces")) {
            // (unique after decodeList's dedup; two ids may still be alike in a hand-made link)
            items(list.places, key = { "shared-${placeKey(it.place)}" }) { s ->
                PlaceRow(
                    s.place,
                    if (isSaved(s)) R.drawable.ic_star_filled else placeIcon(s.place),
                    onClick = { vm.showPlace(vm.ownOr(s.place)) },
                    extra = s.note?.let { note -> { Text(note, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) } },
                )
            }
        }
    }
}

/**
 * "Share list": the list as a link for the system's share sheet, with or without the notes
 * (web: `ShareListDialog`; the web's QR code is for a phone to scan, a phone shares the link).
 * Home and work are never in it.
 */
@Composable
fun ShareListDialog(name: String?, places: List<SavedPlace>, saved: List<SavedPlace>, serverUrl: String, onDismiss: () -> Unit) {
    val context = LocalContext.current
    var withNotes by rememberSaveable { mutableStateOf(false) }
    val shared = shareablePlaces(places, withNotes, saved)
    val tooMany = shared.size > MAX_SHARED_PLACES
    val link = remember(name, shared, serverUrl) { if (tooMany) "" else sharedListLink(SharedList(name.orEmpty(), shared), serverUrl) }
    val title = stringResource(R.string.shareListNamed, name ?: stringResource(R.string.savedPlaces))
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (tooMany) {
                    Text(
                        stringResource(R.string.shareListTooMany, shared.size.toString(), MAX_SHARED_PLACES.toString()),
                        Modifier.padding(bottom = 8.dp).testTag("shareListTooMany"),
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
                if (link.length > LONG_LINK) {
                    Text(stringResource(R.string.shareListLong), Modifier.padding(bottom = 8.dp), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
                }
                Text(
                    stringResource(R.string.shareListHint) + if (shared.size < places.size) " " + stringResource(R.string.shareListNoHome) else "",
                    style = MaterialTheme.typography.bodyMedium,
                )
                if (places.any { it.note != null && it.label == null }) {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = 8.dp)) {
                        Checkbox(checked = withNotes, onCheckedChange = { withNotes = it }, modifier = Modifier.testTag("shareListNotes"))
                        Text(stringResource(R.string.shareListNotes))
                    }
                }
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link).putExtra(Intent.EXTRA_SUBJECT, title)
                    context.startActivity(Intent.createChooser(send, title))
                    onDismiss()
                },
                enabled = shared.isNotEmpty() && !tooMany && serverUrl.isNotEmpty(),
                modifier = Modifier.testTag("shareListSend"),
            ) { Text(stringResource(R.string.share)) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
        modifier = Modifier.testTag("shareListDialog"),
    )
}
