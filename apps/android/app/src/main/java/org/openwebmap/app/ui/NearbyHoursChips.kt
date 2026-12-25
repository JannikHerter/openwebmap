package org.openwebmap.app.ui

import android.text.format.DateFormat
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.model.NearbyHours
import org.openwebmap.app.core.model.hoursOn
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle

/** "Open now", "Open Sat 20:00". */
@Composable
internal fun hoursLabel(hours: NearbyHours): String = when (hours) {
    NearbyHours.Now -> stringResource(R.string.openNow)
    is NearbyHours.At -> stringResource(
        R.string.openAtTime,
        hours.day.dayOfWeek.getDisplayName(TextStyle.SHORT, LocalConfiguration.current.locales[0]),
        clockTime(LocalContext.current, hours.millis, hours.zone),
    )
}

/** `zone`: the searched area's, the clock its hours are chosen on. */
@Composable
internal fun NearbyHoursChips(hours: NearbyHours?, zone: ZoneId, onChange: (NearbyHours?) -> Unit) {
    val now = hours == NearbyHours.Now
    FilterChip(
        selected = now,
        onClick = { onChange(if (now) null else NearbyHours.Now) },
        label = { Text(stringResource(R.string.openNow)) },
        leadingIcon = { OwmIcon(R.drawable.ic_clock, null, size = 18.dp) },
        modifier = Modifier.testTag("openOnly"),
    )
    val custom = hours as? NearbyHours.At
    val context = LocalContext.current
    val locale = LocalConfiguration.current.locales[0]
    var editing by rememberSaveable { mutableStateOf(false) }
    FilterChip(
        selected = custom != null,
        onClick = { editing = true },
        label = {
            Text(if (custom == null) stringResource(R.string.openAt) else hoursLabel(custom))
        },
        trailingIcon = { OwmIcon(R.drawable.ic_chevron_down, null, size = 16.dp) },
        modifier = Modifier.testTag("openAt"),
    )
    if (!editing) return

    val start = rememberSaveable { ZonedDateTime.now(zone) }
    var day by rememberSaveable { mutableStateOf(custom?.day ?: start.toLocalDate()) }
    var hour by rememberSaveable { mutableStateOf(custom?.hour ?: start.hour) }
    val options = remember(day, zone) { hoursOn(day, zone) }
    val selected = options.first { it.hour >= hour }
    val date = remember(locale) { DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, "EEEEdMMM"), locale) }
    AlertDialog(
        onDismissRequest = { editing = false },
        title = { Text(stringResource(R.string.openingHours)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(stringResource(R.string.openAtHint))
                HoursMenu(day.format(date), "openDay") { close ->
                    for (offset in 0L..6L) {
                        val choice = start.toLocalDate().plusDays(offset)
                        DropdownMenuItem(
                            text = { Text(choice.format(date)) },
                            onClick = { day = choice; close() },
                            modifier = Modifier.testTag("openDay_${choice.dayOfWeek.name}"),
                        )
                    }
                }
                HoursMenu(clockTime(context, selected.millis, zone), "openHour") { close ->
                    for (choice in options) DropdownMenuItem(
                        text = { Text(clockTime(context, choice.millis, zone)) },
                        onClick = { hour = choice.hour; close() },
                        modifier = Modifier.testTag("openHour_${choice.hour}"),
                    )
                }
                if (hours != null) TextButton(
                    onClick = { editing = false; onChange(null) },
                    modifier = Modifier.testTag("clearHours"),
                ) { Text(stringResource(R.string.clearHours)) }
            }
        },
        dismissButton = { TextButton(onClick = { editing = false }) { Text(stringResource(R.string.cancel)) } },
        confirmButton = {
            TextButton(onClick = { editing = false; onChange(selected) }, modifier = Modifier.testTag("applyHours")) {
                Text(stringResource(R.string.done))
            }
        },
    )
}

@Composable
private fun HoursMenu(label: String, tag: String, items: @Composable (() -> Unit) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        OutlinedButton(onClick = { expanded = true }, modifier = Modifier.fillMaxWidth().testTag(tag)) {
            Text(label, Modifier.weight(1f))
            OwmIcon(R.drawable.ic_chevron_down, null, size = 18.dp)
        }
        DropdownMenu(expanded, onDismissRequest = { expanded = false }) { items { expanded = false } }
    }
}
