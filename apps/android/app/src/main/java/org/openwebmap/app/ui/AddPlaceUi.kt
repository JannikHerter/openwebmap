package org.openwebmap.app.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.api.NOTE_LIMIT
import org.openwebmap.app.core.api.NoteResult
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.KindGroup
import org.openwebmap.app.core.text.MISSING_KINDS
import org.openwebmap.app.core.text.MissingMax
import org.openwebmap.app.core.text.MissingNoteLabels
import org.openwebmap.app.core.text.MissingPlace
import org.openwebmap.app.core.text.MissingProblem
import org.openwebmap.app.core.text.missingPlaceNoteText
import org.openwebmap.app.core.text.missingPlaceProblem
import org.openwebmap.app.core.text.noteHours
import org.openwebmap.app.core.text.pickedHours
import java.util.Locale

/**
 * "Add a missing place" (web: ui/AddPlacePanel.tsx): a shop, practice or café the map doesn't
 * have becomes an anonymous OpenStreetMap note at the pin, with the tags a mapper would set
 * (core/text/MissingPlace.kt), sent through the places service like "Report a problem" (ADR
 * 0006). A panel, not a dialog: the map stays usable, and a tap on it moves the pin. What is
 * filled in lives in the view model (`AddPlaceUi`).
 */
@Composable
fun AddPlacePanel(vm: AppViewModel, form: AddPlaceUi) {
    val context = LocalContext.current
    val language = vm.strings.language
    var choosing by remember { mutableStateOf(false) }
    val kind = MISSING_KINDS.firstOrNull { it.id == form.kindId }
    val picked = pickedHours(form.hoursBlocks.orEmpty())
    val dayName = rememberDayNames()
    val place = MissingPlace(form.name, kind, form.hours, noteHours(form.hoursBlocks, null, dayName), form.website, form.phone, form.note)
    val problem = missingPlaceProblem(place)
    val labels = MissingNoteLabels(
        title = stringResource(R.string.addPlaceNoteTitle),
        kind = stringResource(R.string.addPlaceKind),
        hours = stringResource(R.string.openingHours),
        unknown = stringResource(R.string.hoursUnknown),
        tags = stringResource(R.string.addPlaceNoteTags),
    )
    val note = kind?.let { missingPlaceNoteText(place, it, labels, language) }
    val tooLong = (note?.length ?: 0) > NOTE_LIMIT
    val savedNote = stringResource(R.string.addPlaceSavedNote)

    Column(Modifier.verticalScroll(rememberScrollState()).testTag("addPlacePanel")) {
        PanelHeader(stringResource(R.string.addPlaceTitle), onBack = { vm.back() })
        Column(Modifier.padding(horizontal = 16.dp).padding(bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            val sent = form.sent
            if (sent != null) {
                Text(stringResource(R.string.reportSent), Modifier.testTag("addPlaceSent").semantics { liveRegion = LiveRegionMode.Polite })
                Text(stringResource(R.string.addPlaceNext))
                Text(
                    stringResource(R.string.reportView),
                    Modifier.clickable(role = Role.Button) { openPage(context, sent.url) }.padding(vertical = 4.dp),
                    color = MaterialTheme.colorScheme.primary,
                )
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
                    TextButton(
                        onClick = {
                            val at = form.at
                            val kept = vm.saveReported(
                                Place(
                                    id = "pin:%.6f,%.6f".format(Locale.ROOT, at.lon, at.lat),
                                    name = form.name.replace(Regex("\\s+"), " ").trim(),
                                    lngLat = at,
                                    category = kind?.tags?.firstOrNull()?.let { (k, v) -> "$k=$v" },
                                ),
                                "$savedNote ${sent.url}",
                            )
                            if (kept) vm.editAddPlace { it.copy(saved = true) }
                        },
                        enabled = !form.saved,
                        modifier = Modifier.testTag("addPlaceSave"),
                    ) { Text(stringResource(if (form.saved) R.string.saved else R.string.addPlaceSave)) }
                    Button(onClick = { vm.back() }) { Text(stringResource(R.string.close)) }
                }
                return@Column
            }
            // from a search the pin is only where the map looks: the user taps the place first
            Text(
                if (form.placed) stringResource(R.string.addPlacePin) + " " + "%.5f, %.5f".format(Locale.ROOT, form.at.lat, form.at.lon)
                else stringResource(R.string.addPlacePinFirst),
                Modifier.testTag("addPlacePin"),
                style = if (form.placed) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.titleSmall,
            )
            OutlinedTextField(
                value = form.name,
                onValueChange = { v -> vm.editAddPlace { it.copy(name = v.take(MissingMax.NAME)) } },
                label = { Text(stringResource(R.string.addPlaceName)) },
                singleLine = true,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words),
                enabled = !form.sending,
                modifier = Modifier.fillMaxWidth().testTag("addPlaceName"),
            )
            Text(stringResource(R.string.addPlaceKind), style = MaterialTheme.typography.labelLarge)
            Box {
                OutlinedButton(onClick = { choosing = true }, Modifier.fillMaxWidth().testTag("addPlaceKind"), enabled = !form.sending) {
                    Text(kind?.name(language) ?: stringResource(R.string.addPlaceChoose))
                }
                DropdownMenu(expanded = choosing, onDismissRequest = { choosing = false }) {
                    for (group in KindGroup.entries) {
                        Text(
                            stringResource(groupLabel(group)),
                            Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        for (k in MISSING_KINDS.filter { it.group == group }) DropdownMenuItem(
                            text = { Text(k.name(language)) },
                            onClick = {
                                vm.editAddPlace { it.copy(kindId = k.id) }
                                choosing = false
                            },
                            modifier = Modifier.testTag("addPlaceKind:${k.id}"),
                        )
                        if (group != KindGroup.entries.last()) HorizontalDivider()
                    }
                }
            }
            val optional = stringResource(R.string.optional)
            OutlinedTextField(
                value = form.hours,
                onValueChange = { v -> vm.editAddPlace { it.copy(hours = v.take(MissingMax.HOURS)) } },
                label = { Text("${stringResource(R.string.openingHours)} $optional") },
                placeholder = { Text(stringResource(R.string.addPlaceHoursExample)) },
                singleLine = true,
                enabled = !form.sending,
                modifier = Modifier.fillMaxWidth().testTag("addPlaceHours"),
            )
            HoursPicker(form.hoursBlocks, enabled = !form.sending) { blocks -> vm.editAddPlace { it.copy(hoursBlocks = blocks) } }
            OutlinedTextField(
                value = form.website,
                onValueChange = { v -> vm.editAddPlace { it.copy(website = v.take(MissingMax.WEBSITE)) } },
                label = { Text("${stringResource(R.string.website)} $optional") },
                placeholder = { Text("https://") },
                singleLine = true,
                isError = problem == MissingProblem.WEBSITE,
                supportingText = if (problem == MissingProblem.WEBSITE) ({ Text(stringResource(R.string.addPlaceBadWebsite)) }) else null,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                enabled = !form.sending,
                modifier = Modifier.fillMaxWidth().testTag("addPlaceWebsite"),
            )
            OutlinedTextField(
                value = form.phone,
                onValueChange = { v -> vm.editAddPlace { it.copy(phone = v.take(MissingMax.PHONE)) } },
                label = { Text("${stringResource(R.string.phone)} $optional") },
                singleLine = true,
                isError = problem == MissingProblem.PHONE,
                supportingText = if (problem == MissingProblem.PHONE) ({ Text(stringResource(R.string.addPlaceBadPhone)) }) else null,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                enabled = !form.sending,
                modifier = Modifier.fillMaxWidth().testTag("addPlacePhone"),
            )
            OutlinedTextField(
                value = form.note,
                onValueChange = { v -> vm.editAddPlace { it.copy(note = v.take(MissingMax.NOTE)) } },
                label = {
                    Text(if (kind != null && kind.tags.isEmpty()) stringResource(R.string.addPlaceWhatIsIt) else "${stringResource(R.string.addPlaceNote)} $optional")
                },
                minLines = 2,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                enabled = !form.sending,
                modifier = Modifier.fillMaxWidth().testTag("addPlaceNote"),
            )
            Text(stringResource(R.string.addPlaceHint), style = MaterialTheme.typography.bodySmall)
            if (tooLong) Text(stringResource(R.string.noteTooLong), Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = MaterialTheme.typography.bodySmall)
            form.result?.let { r ->
                Text(
                    stringResource(if (r is NoteResult.TooMany) R.string.reportTooMany else R.string.reportFailed),
                    Modifier.testTag("addPlaceError"),
                    color = MaterialTheme.colorScheme.error,
                )
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                // (while sending: the answer says whether the note went out; leaving by back
                // is still possible, the note goes out anyway)
                TextButton(onClick = { vm.back() }, enabled = !form.sending) { Text(stringResource(R.string.cancel)) }
                Button(
                    onClick = { note?.let(vm::sendMissingPlace) },
                    enabled = !form.sending && problem == null && picked.problem == null && !tooLong && form.placed,
                    modifier = Modifier.testTag("addPlaceSend"),
                ) { Text(stringResource(if (form.sending) R.string.reportSending else R.string.reportSend)) }
            }
        }
    }
}

private fun groupLabel(group: KindGroup): Int = when (group) {
    KindGroup.SHOP -> R.string.addPlaceShops
    KindGroup.HEALTH -> R.string.addPlaceHealth
    KindGroup.FOOD -> R.string.addPlaceFood
    KindGroup.OTHER -> R.string.addPlaceOther
}
