package org.openwebmap.app.ui

import android.content.ContentResolver
import android.net.Uri
import android.provider.OpenableColumns
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Checkbox
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.openwebmap.app.R
import org.openwebmap.app.core.importer.ImportChoice
import org.openwebmap.app.core.importer.ImportItem
import org.openwebmap.app.core.importer.ImportReview
import org.openwebmap.app.core.importer.ImportReview.Lookup
import org.openwebmap.app.core.importer.PickedFile
import org.openwebmap.app.core.model.MAX_SAVED
import org.openwebmap.app.ui.AppViewModel.FileImport

/** A file from the system's picker: its name can be that of a list. Asks the app it is from: not on the main thread. */
internal fun pickedFile(resolver: ContentResolver, uri: Uri): PickedFile {
    val name = try {
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
    } catch (_: RuntimeException) {
        // (the app the file is from can do anything here)
        null
    }
    return PickedFile(name ?: uri.lastPathSegment.orEmpty()) { resolver.openInputStream(uri) }
}

/** What an import of files is at: reading, the review as a dialog, what became of it (web: importer/ImportDialog.tsx). */
@Composable
internal fun FileImportStatus(vm: AppViewModel) {
    val state by vm.fileImport.collectAsStateWithLifecycle()
    when (val now = state) {
        null, FileImport.Saving -> {}
        FileImport.Reading -> Row(verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.importReading), Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite })
            TextButton(onClick = vm::closeImport) { Text(stringResource(R.string.cancel)) }
        }
        is FileImport.Review -> ImportReviewDialog(vm, now.review)
        is FileImport.Empty -> Outcome(
            stringResource(
                when {
                    now.read.tooBig -> R.string.importTooBig
                    now.read.damaged -> R.string.importDamaged
                    now.read.shapes -> R.string.importShapes
                    else -> R.string.importNone
                },
            ),
        )
        is FileImport.Saved -> Outcome(
            when {
                now.skipped > 0 -> stringResource(R.string.importFull, MAX_SAVED.toString(), now.n.toString(), now.skipped.toString())
                now.n > 0 -> pluralStringResource(R.plurals.importedN, now.n, now.n)
                else -> stringResource(R.string.importNone)
            },
        )
    }
}

@Composable
private fun Outcome(text: String) = Text(
    text,
    Modifier.padding(vertical = 8.dp).testTag("importOutcome").semantics { liveRegion = LiveRegionMode.Polite },
    style = MaterialTheme.typography.bodyMedium,
)

/** What is in the files, before anything is saved: the places that are ready, those only roughly known, those without a position. */
@Composable
private fun ImportReviewDialog(vm: AppViewModel, review: ImportReview) {
    val places by vm.places.collectAsStateWithLifecycle()
    val file by vm.file.collectAsStateWithLifecycle()
    val saved = places.saved
    val roughAddress = stringResource(R.string.importRoughAddress)
    val choice by produceState<ImportChoice?>(null, review.items, review.leftOut, review.wanted, saved) {
        value = vm.importChoice(review, saved, roughAddress)
    }
    val chosen = choice?.places.orEmpty()
    val skipped = choice?.skipped ?: 0
    // the groups whose places are shown, by their key below
    var open by remember { mutableStateOf(emptySet<String>()) }
    fun toggle(key: String) {
        open = if (key in open) open - key else open + key
    }
    AlertDialog(
        onDismissRequest = vm::closeImport,
        // (a tap beside it must not throw away what was looked up)
        properties = DialogProperties(dismissOnClickOutside = false),
        title = { Text(stringResource(R.string.importPlaces)) },
        text = {
            LazyColumn(Modifier.fillMaxWidth().testTag("importReview")) {
                // (what is missing comes first: the lists below can be long)
                if (review.read.tooBig) item { Missing(stringResource(R.string.importTooBig)) }
                if (review.read.damaged) item { Missing(stringResource(R.string.importDamaged)) }
                item { LookupCard(vm, review) }
                if (review.lists.isNotEmpty()) {
                    item { Heading(pluralStringResource(R.plurals.importReady, review.lists.values.sumOf { it.size }, review.lists.values.sumOf { it.size })) }
                }
                for ((list, items) in review.lists) {
                    val key = "list:$list"
                    item {
                        Group(
                            list.ifEmpty { stringResource(R.string.notOnList) }, items.size, key in open, { toggle(key) },
                            checked = list !in review.leftOut,
                        ) { on -> vm.changeImport { it.copy(leftOut = if (on) it.leftOut - list else it.leftOut + list) } }
                    }
                    if (key in open) places(items)
                }
                if (review.rough.isNotEmpty()) {
                    item {
                        Heading(pluralStringResource(R.plurals.importRough, review.rough.size, review.rough.size), stringResource(R.string.importRoughHint))
                        Group(
                            stringResource(R.string.importAll), review.rough.size, "rough" in open, { toggle("rough") },
                            checked = review.rough.all { it.index in review.wanted },
                        ) { on -> vm.changeImport { r -> r.copy(wanted = if (on) r.rough.mapTo(HashSet()) { it.index } else emptySet()) } }
                    }
                    if ("rough" in open) {
                        items(review.rough) { (index, item) ->
                            Tick(item.name, index in review.wanted, Modifier.padding(start = 16.dp)) { on ->
                                vm.changeImport { it.copy(wanted = if (on) it.wanted + index else it.wanted - index) }
                            }
                        }
                    }
                }
                if (review.missing.isNotEmpty()) {
                    item {
                        Heading(pluralStringResource(R.plurals.importMissing, review.missing.size, review.missing.size), stringResource(R.string.importMissingHint))
                        Count(review.missing.size, "missing" in open) { toggle("missing") }
                    }
                    if ("missing" in open) places(review.missing)
                }
                item {
                    if (review.read.shapes) Hint(stringResource(R.string.importShapes))
                    if (review.read.drawing.isNotEmpty() && file?.file?.read !== review.read) {
                        TextButton(onClick = { vm.showImported(review.read) }, Modifier.testTag("importShow")) { Text(stringResource(R.string.fileShow)) }
                    }
                    if (skipped > 0) Hint(stringResource(R.string.transferFull, skipped.toString(), MAX_SAVED.toString()))
                }
            }
        },
        confirmButton = {
            Button(onClick = { vm.saveImport(chosen) }, enabled = chosen.isNotEmpty() && choice?.isOf(review, saved) == true, modifier = Modifier.testTag("importSave")) {
                Text(pluralStringResource(R.plurals.importSave, chosen.size, chosen.size))
            }
        },
        dismissButton = { TextButton(onClick = vm::closeImport) { Text(stringResource(R.string.cancel)) } },
        modifier = Modifier.testTag("importDialog"),
    )
}

/** Asks before names and addresses go to our search, for the places the file has no position for. */
@Composable
private fun LookupCard(vm: AppViewModel, review: ImportReview) {
    val lookup = review.lookup
    if (lookup !is Lookup.Running && (review.open == 0 || lookup == Lookup.Done)) return
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp)) {
            if (lookup is Lookup.Running) {
                val text = stringResource(R.string.importLookingUp, lookup.done.toString(), lookup.of.toString())
                Text(text)
                LinearProgressIndicator(
                    progress = { lookup.done.toFloat() / lookup.of },
                    Modifier.fillMaxWidth().padding(vertical = 12.dp).semantics { contentDescription = text },
                )
                TextButton(onClick = vm::stopImportLookup) { Text(stringResource(R.string.importLookupStop)) }
            } else {
                Text(pluralStringResource(R.plurals.importLookupHint, review.open, review.open), style = MaterialTheme.typography.bodyMedium)
                if (lookup == Lookup.Failed) Text(stringResource(R.string.importLookupFailed), Modifier.padding(top = 8.dp), color = MaterialTheme.colorScheme.error)
                Button(onClick = vm::lookUpImport, modifier = Modifier.padding(top = 8.dp).testTag("importLookup")) {
                    Text(stringResource(R.string.importLookup))
                }
            }
        }
    }
}

@Composable
private fun Missing(text: String) = Text(text, Modifier.padding(bottom = 12.dp), style = MaterialTheme.typography.bodyMedium)

@Composable
private fun Heading(text: String, hint: String? = null) {
    Text(text, Modifier.padding(top = 16.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
    if (hint != null) Hint(hint)
}

@Composable
private fun Hint(text: String) = Text(text, Modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodySmall)

/** A checkbox for all of a group's places, and how many they are: that opens the list of them. */
@Composable
private fun Group(name: String, count: Int, open: Boolean, onOpen: () -> Unit, checked: Boolean, onCheck: (Boolean) -> Unit) {
    if (LocalDensity.current.fontScale >= 1.5f) {
        // (the name would have no room beside it)
        Tick(name, checked, onCheck = onCheck)
        Count(count, open, onOpen)
    } else {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Tick(name, checked, Modifier.weight(1f), onCheck)
            Count(count, open, onOpen)
        }
    }
}

@Composable
private fun Tick(name: String, checked: Boolean, modifier: Modifier = Modifier, onCheck: (Boolean) -> Unit) {
    Row(
        modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(checked, role = Role.Checkbox, onValueChange = onCheck),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(checked = checked, onCheckedChange = null, modifier = Modifier.padding(end = 12.dp))
        Text(name)
    }
}

@Composable
private fun Count(count: Int, open: Boolean, onOpen: () -> Unit) {
    TextButton(onClick = onOpen, modifier = Modifier.semantics { if (open) collapse { onOpen(); true } else expand { onOpen(); true } }) {
        Text(pluralStringResource(R.plurals.timelinePlaces, count, count))
        OwmIcon(if (open) R.drawable.ic_arrow_up else R.drawable.ic_chevron_down, null, Modifier.padding(start = 4.dp), size = 18.dp)
    }
}

private fun LazyListScope.places(items: List<ImportItem>) = items(items) { item ->
    val found = item.found
    Column(Modifier.padding(start = 16.dp, top = 4.dp, bottom = 4.dp)) {
        Text(found?.name ?: item.name, style = MaterialTheme.typography.bodyMedium)
        (if (found != null) found.address else item.extra.address)?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
