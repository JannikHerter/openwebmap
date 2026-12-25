package org.openwebmap.app.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconToggleButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import org.openwebmap.app.R
import org.openwebmap.app.core.model.MAX_LIST_NAME
import org.openwebmap.app.core.model.MAX_NOTE
import org.openwebmap.app.core.model.MAX_OWN_LABEL
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.SavedGroup
import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.model.groupByList
import org.openwebmap.app.core.model.listNames
import org.openwebmap.app.core.model.lists
import org.openwebmap.app.core.model.splitEmoji
import org.openwebmap.app.core.api.inOrder
import org.openwebmap.app.core.text.renamedPin
import org.openwebmap.app.data.Places

/* The user's saved places and lists (web: place/SavedPanel.tsx, place/SavedDetails.tsx). */

/** A list's name without its emoji. */
fun listTitle(list: String): String = splitEmoji(list).text.ifEmpty { list }

/** Home, work, the user's own labels, then the others. */
fun byLabel(saved: List<SavedPlace>): List<SavedPlace> = saved.sortedBy { it.label?.ordinal ?: if (it.ownLabel != null) 8 else 9 }

@Composable
private fun placeCount(n: Int): String =
    if (n == 1) stringResource(R.string.sharedListOnePlace) else stringResource(R.string.sharedListPlaces, n.toString())

/** (home and work alone: nothing to share) */
private fun shareable(places: List<SavedPlace>) = places.any { it.label == null }

/** All the lists, then the places on none, then the recent ones. */
@Composable
fun SavedPanel(vm: AppViewModel, saved: Places, serverUrl: String) {
    val groups = remember(saved.saved) { groupByList(saved.saved) }
    val lists = groups.filter { it.list != null }
    val general = groups.firstOrNull { it.list == null }
    var sharing by remember { mutableStateOf(false) }
    val share: @Composable () -> Unit = {
        if (general != null && shareable(general.places)) {
            IconButton(onClick = { sharing = true }, Modifier.testTag("shareGeneralList")) {
                OwmIcon(R.drawable.ic_share, stringResource(R.string.shareList))
            }
        }
    }
    Column {
        PanelHeader(stringResource(R.string.savedPlaces), onBack = { vm.back() }, actions = { if (lists.isEmpty()) share() })
        LazyColumn(Modifier.testTag("savedList")) {
            if (saved.connections.isNotEmpty()) item(key = "savedConnections") { SectionTitle(stringResource(R.string.savedConnections)) }
            items(inOrder(saved.connections, vm.now()), key = { "connection-${it.key}" }) { c -> Box(Modifier.animateItem()) { SavedConnectionRow(vm, c) } }
            if (saved.trips.isNotEmpty()) item(key = "pinnedRoutes") { SectionTitle(stringResource(R.string.pinnedRoutes)) }
            items(saved.trips, key = { "trip-${renamedPin(it, "")}" }) { pin -> Box(Modifier.animateItem()) { PinnedRow(vm, pin) } }
            if ((saved.trips.isNotEmpty() || saved.connections.isNotEmpty()) && lists.isNotEmpty()) item(key = "lists") { SectionTitle(stringResource(R.string.placeLists)) }
            if (groups.isEmpty()) item { StatusRow(stringResource(R.string.noSavedPlaces)) }
            items(lists, key = { "list-${it.list}" }) { group -> ListRow(vm, group, shown = group.list !in saved.hiddenLists) }
            if (general != null) {
                if (lists.isNotEmpty()) item(key = "notOnList") {
                    val title = stringResource(R.string.notOnList)
                    Row(Modifier.padding(end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.weight(1f)) { SectionTitle(title) }
                        share()
                        ShownSwitch(title, "" !in saved.hiddenLists) { vm.setListShown("", it) }
                    }
                }
                items(byLabel(general.places), key = { "saved-${it.place.id}" }) { s ->
                    // (a removed one fades out, the others close up)
                    Box(Modifier.animateItem()) { SavedRow(vm, s, list = null) }
                }
            }
            if (groups.isNotEmpty()) item(key = "savedHint") {
                Text(
                    stringResource(R.string.savedHint),
                    Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (saved.recent.isNotEmpty()) {
                item {
                    // "Clear" on the title's line (the title has room above it, the button doesn't)
                    Row {
                        Box(Modifier.weight(1f).alignByBaseline()) { SectionTitle(stringResource(R.string.recent)) }
                        TextButton(onClick = vm::clearRecent, Modifier.alignByBaseline().padding(end = 8.dp)) { Text(stringResource(R.string.clearRecent)) }
                    }
                }
                items(saved.recent, key = { "recent-${it.id}" }) { place ->
                    PlaceRow(place, R.drawable.ic_history, onClick = { vm.showPlace(place) })
                }
            }
        }
    }
    if (sharing && general != null) ShareListDialog(null, general.places, saved.saved, serverUrl, onDismiss = { sharing = false })
}

/** The eye that puts a list's places on the map, or takes them off it. */
@Composable
private fun ShownSwitch(title: String, shown: Boolean, onChange: (Boolean) -> Unit) = IconToggleButton(shown, onChange) {
    OwmIcon(
        if (shown) R.drawable.ic_eye else R.drawable.ic_eye_off,
        stringResource(R.string.listOnMapNamed, title),
        size = 20.dp,
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun ListRow(vm: AppViewModel, group: SavedGroup, shown: Boolean) {
    val list = group.list ?: return
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button) { vm.openList(list) }.heightIn(min = 56.dp).padding(start = 16.dp, end = 8.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PlaceIcon(R.drawable.ic_star, splitEmoji(list).emoji)
        Column(Modifier.weight(1f).padding(start = 16.dp)) {
            Text(listTitle(list), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge)
            Text(placeCount(group.places.size), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        ShownSwitch(listTitle(list), shown) { vm.setListShown(list, it) }
    }
}

/** A saved place in a list (null: on none), with its label and note, and the button that takes it off. */
@Composable
private fun SavedRow(vm: AppViewModel, s: SavedPlace, list: String?) {
    val extra = listOfNotNull(s.ownLabel, s.note?.replace(Regex("\\s+"), " ")).joinToString(" · ")
    PlaceRow(
        s.place,
        savedIcon(s.label),
        onClick = { vm.showPlace(s.place) },
        emoji = s.ownLabel?.let { splitEmoji(it).emoji },
        action = {
            IconButton(onClick = { vm.removeSaved(s.place, list) }) {
                OwmIcon(R.drawable.ic_trash, stringResource(R.string.removePlace, s.place.name))
            }
        },
        extra = if (extra.isEmpty()) null else {
            { Text(extra, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        },
    )
}

/** A place as the user calls it ("👵 Granny"), to choose where to go; its name follows, where it says more. */
@Composable
fun OwnRow(s: SavedPlace, onClick: () -> Unit) {
    val (emoji, words) = s.ownLabel?.let(::splitEmoji) ?: return PlaceRow(s.place, savedIcon(s.label), onClick)
    val title = words.ifEmpty { s.place.name }
    val detail = listOfNotNull(s.place.name.takeIf { it != title && s.place.address?.startsWith(it) != true }, s.place.address)
    PlaceRow(s.place.copy(name = title, address = detail.joinToString(", ").ifEmpty { null }), savedIcon(s.label), onClick, emoji = emoji)
}

private enum class ListTask { RENAME, DELETE, SHARE }

/** One list: its places, and renaming, sharing and deleting it. */
@Composable
fun SavedListPanel(vm: AppViewModel, saved: Places, list: String, serverUrl: String) {
    val places = remember(saved.saved, list) { saved.saved.filter { list in it.lists } }
    var task by rememberSaveable(list) { mutableStateOf<ListTask?>(null) }
    val (emoji, _) = splitEmoji(list)
    Column(Modifier.testTag("listPanel")) {
        PanelHeader(listOfNotNull(emoji, listTitle(list).takeIf { it != emoji }).joinToString(" "), onBack = { vm.back() }, actions = {
            if (places.isNotEmpty()) {
                if (shareable(places)) IconButton(onClick = { task = ListTask.SHARE }) { OwmIcon(R.drawable.ic_share, stringResource(R.string.shareList)) }
                IconButton(onClick = { task = ListTask.RENAME }) { OwmIcon(R.drawable.ic_edit, stringResource(R.string.renameList)) }
                IconButton(onClick = { task = ListTask.DELETE }) { OwmIcon(R.drawable.ic_trash, stringResource(R.string.deleteList)) }
            }
        })
        LazyColumn(Modifier.testTag("listPlaces")) {
            item { StatusRow(if (places.isEmpty()) stringResource(R.string.listEmpty) else placeCount(places.size)) }
            if (places.isNotEmpty()) item(key = "onMap") {
                val shown = list !in saved.hiddenLists
                FlowRow(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = shown,
                        onClick = { vm.setListShown(list, !shown) },
                        label = { Text(stringResource(R.string.listOnMap)) },
                        leadingIcon = { OwmIcon(if (shown) R.drawable.ic_eye else R.drawable.ic_eye_off, null, size = 18.dp) },
                        shape = CircleShape,
                        modifier = Modifier.testTag("listOnMap"),
                    )
                    AssistChip(
                        onClick = { vm.zoomToList(list) },
                        label = { Text(stringResource(R.string.listZoom)) },
                        leadingIcon = { OwmIcon(R.drawable.ic_map, null, size = 18.dp) },
                        shape = CircleShape,
                        modifier = Modifier.testTag("listZoom"),
                    )
                }
            }
            items(byLabel(places), key = { "saved-${it.place.id}" }) { s -> Box(Modifier.animateItem()) { SavedRow(vm, s, list) } }
        }
    }
    when (task) {
        ListTask.RENAME -> NameDialog(
            title = stringResource(R.string.renameList),
            initial = list,
            max = MAX_LIST_NAME,
            icons = true,
            onDismiss = { task = null },
        ) {
            task = null
            vm.renameList(list, it)
        }
        ListTask.DELETE -> DeleteListDialog(listTitle(list), onDismiss = { task = null }) { andPlaces ->
            task = null
            vm.deleteList(list, andPlaces)
        }
        ListTask.SHARE -> ShareListDialog(list, places, saved.saved, serverUrl, onDismiss = { task = null })
        null -> Unit
    }
}

@Composable
private fun DeleteListDialog(name: String, onDismiss: () -> Unit, onDelete: (andPlaces: Boolean) -> Unit) = AlertDialog(
    onDismissRequest = onDismiss,
    title = { Text("${stringResource(R.string.deleteList)}: $name") },
    text = {
        Column {
            TextButton(onClick = { onDelete(false) }, Modifier.fillMaxWidth().testTag("deleteListKeep")) { Text(stringResource(R.string.deleteListKeep)) }
            TextButton(onClick = { onDelete(true) }, Modifier.fillMaxWidth().testTag("deleteListAll")) {
                Text(stringResource(R.string.deleteListAll), color = MaterialTheme.colorScheme.error)
            }
            Text(stringResource(R.string.deleteListHint), Modifier.padding(top = 8.dp), style = MaterialTheme.typography.bodyMedium)
        }
    },
    confirmButton = {},
    dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
    modifier = Modifier.testTag("deleteListDialog"),
)

/** Offered as a list's icon; any other emoji can be typed. */
private val ICONS = listOf("⭐", "❤️", "🍽️", "☕", "🍺", "🏖️", "⛰️", "🏛️", "🛏️", "🛍️", "🎉", "👪")

/**
 * A name to type: of a list, with emojis to pick as its icon (`icons`: the emoji is the start of
 * the name), of a pinned trip, or the user's own label. `onDone` gets it as typed.
 */
@Composable
fun NameDialog(
    title: String,
    initial: String,
    max: Int,
    placeholder: String? = null,
    icons: Boolean = false,
    /** Nothing typed is an answer too: it takes the label away. */
    canBeEmpty: Boolean = false,
    onDismiss: () -> Unit,
    onDone: (String) -> Unit,
) {
    var field by rememberSaveable(stateSaver = TextFieldValue.Saver) { mutableStateOf(TextFieldValue(initial, TextRange(initial.length))) }
    val focus = remember { FocusRequester() }
    val chosen = splitEmoji(field.text.trimStart()).emoji
    val ready = field.text.isNotBlank() || canBeEmpty
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                OutlinedTextField(
                    value = field,
                    // (an icon can make a long name too long: then it can only get shorter)
                    onValueChange = { if (it.text.length <= max || it.text.length < field.text.length) field = it },
                    placeholder = placeholder?.let { { Text(it) } },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { if (ready) onDone(field.text) }),
                    modifier = Modifier.fillMaxWidth().focusRequester(focus).testTag("nameField"),
                )
                if (icons) {
                    val pick = { emoji: String? ->
                        val name = listOfNotNull(emoji, splitEmoji(field.text.trimStart()).text).joinToString(" ")
                        field = TextFieldValue(name, TextRange(name.length))
                    }
                    FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(chosen == null, { pick(null) }, { Text(stringResource(R.string.listNoIcon)) }, shape = CircleShape)
                        for (emoji in ICONS) {
                            FilterChip(chosen == emoji, { pick(emoji) }, { Text(emoji) }, Modifier.testTag("icon-$emoji"), shape = CircleShape)
                        }
                    }
                    Text(
                        stringResource(R.string.listIconHint),
                        Modifier.padding(top = 4.dp),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        },
        confirmButton = { TextButton(onClick = { onDone(field.text) }, Modifier.testTag("nameSave"), enabled = ready) { Text(stringResource(R.string.save)) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
        modifier = Modifier.testTag("nameDialog"),
    )
    LaunchedEffect(Unit) { focus.requestFocus() }
}

/** Home, work, or a label of the user's own for a place (web: `SavedDetails`): saves it if needed. */
@Composable
fun LabelChips(vm: AppViewModel, place: Place, entry: SavedPlace?) {
    var naming by rememberSaveable(place.id) { mutableStateOf(false) }
    // what these chips do, in words: they make the place "home" or "work"
    FlowRow(
        Modifier.padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(R.string.markAs), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        for ((label, text) in listOf(PlaceLabel.HOME to R.string.home, PlaceLabel.WORK to R.string.work)) {
            FilterChip(
                selected = entry?.label == label,
                onClick = { vm.toggleLabel(place, label) },
                label = { Text(stringResource(text)) },
                leadingIcon = { OwmIcon(savedIcon(label), null, size = 18.dp) },
                shape = CircleShape,
            )
        }
        val own = entry?.ownLabel
        FilterChip(
            selected = own != null,
            onClick = { naming = true },
            label = { Text(own ?: stringResource(R.string.ownLabel)) },
            leadingIcon = { OwmIcon(if (own == null) R.drawable.ic_plus else R.drawable.ic_edit, null, size = 18.dp) },
            shape = CircleShape,
            modifier = Modifier.testTag("ownLabel"),
        )
    }
    if (naming) NameDialog(
        title = stringResource(R.string.ownLabel),
        initial = entry?.ownLabel.orEmpty(),
        max = MAX_OWN_LABEL,
        placeholder = stringResource(R.string.ownLabelHint),
        canBeEmpty = entry?.ownLabel != null,
        onDismiss = { naming = false },
    ) {
        naming = false
        vm.setOwnLabel(place, it)
    }
}

/**
 * The lists and private note of a saved place, on its card (web: `SavedDetails`). The note is kept
 * as typed (after a short pause), so nothing is lost when the card is closed.
 */
@Composable
fun SavedDetails(vm: AppViewModel, place: Place, entry: SavedPlace, saved: List<SavedPlace>) {
    var note by rememberSaveable(place.id) { mutableStateOf(entry.note.orEmpty()) }
    // what was typed in the last moment before the card closed
    val current by rememberUpdatedState(entry)
    DisposableEffect(place.id) {
        onDispose { if (note != current.note.orEmpty()) vm.setNote(place.id, note) }
    }
    LaunchedEffect(place.id, note) {
        if (note == entry.note.orEmpty()) return@LaunchedEffect
        delay(600)
        vm.setNote(place.id, note)
    }
    // a list whose last place is taken off it is gone, but not from under the finger
    val before = remember(place.id) { listNames(saved) }
    val names = remember(saved, before) { (before + listNames(saved)).distinct() }
    val own = entry.lists
    var naming by rememberSaveable(place.id) { mutableStateOf(false) }
    // folded into a chip until used: an empty field made the card look like a form to fill in
    var noting by rememberSaveable(place.id) { mutableStateOf(note.isNotEmpty()) }
    FlowRow(
        Modifier.padding(horizontal = 16.dp).fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(R.string.placeLists), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        for (name in names) {
            FilterChip(
                selected = name in own,
                onClick = { vm.setOnList(place.id, name, name !in own) },
                label = { Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                shape = CircleShape,
                modifier = Modifier.testTag("list-$name"),
            )
        }
        AssistChip(
            onClick = { naming = true },
            label = { Text(stringResource(R.string.newList)) },
            leadingIcon = { OwmIcon(R.drawable.ic_plus, null, size = 18.dp) },
            shape = CircleShape,
            modifier = Modifier.testTag("newList"),
        )
        if (!noting) AssistChip(
            onClick = { noting = true },
            label = { Text(stringResource(R.string.placeNote)) },
            leadingIcon = { OwmIcon(R.drawable.ic_edit, null, size = 18.dp) },
            shape = CircleShape,
            modifier = Modifier.testTag("addNote"),
        )
    }
    if (noting) {
        OutlinedTextField(
            value = note,
            onValueChange = { note = it.take(MAX_NOTE) },
            label = { Text(stringResource(R.string.placeNote)) },
            placeholder = { Text(stringResource(R.string.placeNoteHint)) },
            minLines = 2,
            modifier = Modifier.padding(horizontal = 16.dp).fillMaxWidth().testTag("placeNote"),
        )
    }
    if (naming) NameDialog(
        title = stringResource(R.string.newList),
        initial = "",
        max = MAX_LIST_NAME,
        placeholder = stringResource(R.string.newListHint),
        icons = true,
        onDismiss = { naming = false },
    ) {
        naming = false
        vm.addToNewList(place.id, it)
    }
}
