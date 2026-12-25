package org.openwebmap.app.ui

import android.app.TimePickerDialog
import android.content.Context
import android.text.format.DateFormat
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AssistChip
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.text.HOLIDAYS
import org.openwebmap.app.core.text.HoursBlock
import org.openwebmap.app.core.text.HoursKind
import org.openwebmap.app.core.text.HoursProblem
import org.openwebmap.app.core.text.PickedSpan
import org.openwebmap.app.core.text.WEEKDAYS
import org.openwebmap.app.core.text.blocksOf
import org.openwebmap.app.core.text.pickedHours
import org.openwebmap.app.core.text.readHours
import org.openwebmap.app.core.text.withBlock
import org.openwebmap.app.core.text.withBreak
import org.openwebmap.app.core.text.withDays
import org.openwebmap.app.core.text.withoutBreak
import java.time.DayOfWeek
import java.time.ZoneOffset
import java.time.format.TextStyle
import java.time.temporal.WeekFields

/** "Mon" (0) … "Sun" in the app's language. */
@Composable
fun rememberDayNames(): (Int) -> String {
    val locale = LocalLocale.current.platformLocale
    return remember(locale) { { DayOfWeek.of(it + 1).getDisplayName(TextStyle.SHORT, locale) } }
}

/**
 * Opening hours by tapping, for "Report a problem" and "Add a missing place" (web:
 * ui/HoursPicker.tsx, ADR 0006): days with the same hours are picked together, and the note gets
 * the `opening_hours` tag. Times are picked on the system's clock, with 12 or 24 hours as the
 * phone shows them.
 *
 * @param blocks null: closed, a button opens it
 * @param before the `opening_hours` the map has
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun HoursPicker(blocks: List<HoursBlock>?, before: String? = null, enabled: Boolean = true, onChange: (List<HoursBlock>?) -> Unit) {
    if (blocks == null) {
        OutlinedButton(onClick = { onChange(blocksOf(before)) }, Modifier.heightIn(min = 48.dp).testTag("hoursPick"), enabled = enabled) {
            OwmIcon(R.drawable.ic_clock, null, size = 18.dp)
            Text(stringResource(R.string.hoursPick), Modifier.padding(start = 8.dp))
        }
        return
    }
    if (!before.isNullOrEmpty() && readHours(before) == null) {
        Text("${stringResource(R.string.hoursDetailed)}\n$before", Modifier.padding(vertical = 8.dp).testTag("hoursDetailed").semantics { liveRegion = LiveRegionMode.Polite })
        return
    }
    val dayName = rememberDayNames()
    fun edit(block: HoursBlock) = onChange(blocks.map { if (it.id == block.id) block else it })
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        blocks.forEachIndexed { i, block ->
            key(block.id) {
                OutlinedCard(Modifier.fillMaxWidth().testTag("hoursBlock$i")) {
                    Column(Modifier.padding(8.dp)) {
                        if (i == 0) FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            val weekdays = WEEKDAYS.take(5)
                            for ((days, text) in listOf(weekdays to "${dayName(0)}–${dayName(4)}", WEEKDAYS to stringResource(R.string.hoursEveryDay))) AssistChip(
                                // (public holidays stay as they are)
                                onClick = { onChange(withDays(blocks, block.id, days + block.days.filter { it == HOLIDAYS })) },
                                label = { Text(text) },
                                enabled = enabled,
                                modifier = Modifier.testTag(if (days == weekdays) "hoursWeekdays" else "hoursEveryDay"),
                            )
                        }
                        DayChips(block, i, enabled, dayName) { onChange(withDays(blocks, block.id, it)) }
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            for ((kind, text) in listOf(HoursKind.OPEN to R.string.hoursOpen, HoursKind.CLOSED to R.string.closedNow, HoursKind.ALWAYS to R.string.hoursAlways)) FilterChip(
                                selected = block.kind == kind,
                                onClick = { edit(block.copy(kind = kind)) },
                                label = { Text(stringResource(text)) },
                                enabled = enabled,
                                modifier = Modifier.testTag("hoursKind$i:$kind"),
                            )
                        }
                        if (block.kind == HoursKind.OPEN) block.spans.forEachIndexed { k, span ->
                            fun change(next: PickedSpan) = edit(block.copy(spans = block.spans.mapIndexed { n, s -> if (n == k) next else s }))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                TimeButton(R.string.hoursFrom, span.from, enabled, Modifier.weight(1f).testTag("hoursFrom$i:$k")) { change(span.copy(from = it)) }
                                TimeButton(R.string.hoursTo, span.to, enabled, Modifier.weight(1f).testTag("hoursTo$i:$k")) { change(span.copy(to = it)) }
                                if (k > 0) IconButton(onClick = { edit(block.copy(spans = withoutBreak(block.spans, k))) }, enabled = enabled) {
                                    OwmIcon(R.drawable.ic_close, stringResource(R.string.hoursNoBreak), size = 18.dp)
                                }
                            }
                            val from = span.from
                            val to = span.to
                            if (from != null && to != null && to != 0 && to < from) Text(stringResource(R.string.hoursNextDay), Modifier.align(Alignment.End), style = MaterialTheme.typography.bodySmall)
                        }
                        FlowRow {
                            if (block.kind == HoursKind.OPEN) TextButton(onClick = { edit(block.copy(spans = withBreak(block.spans))) }, Modifier.testTag("hoursBreak$i"), enabled = enabled) {
                                Text(stringResource(R.string.hoursBreak))
                            }
                            TextButton(onClick = { onChange((blocks - block).ifEmpty { null }) }, Modifier.testTag("hoursRemove$i"), enabled = enabled) {
                                Text(stringResource(R.string.hoursRemove))
                            }
                        }
                    }
                }
            }
        }
        OutlinedButton(onClick = { onChange(withBlock(blocks)) }, Modifier.heightIn(min = 48.dp).testTag("hoursOther"), enabled = enabled) {
            OwmIcon(R.drawable.ic_plus, null, size = 18.dp)
            Text(stringResource(R.string.hoursOther), Modifier.padding(start = 8.dp))
        }
        val picked = pickedHours(blocks, before)
        val result = when (picked.problem) {
            HoursProblem.INCOMPLETE -> stringResource(R.string.hoursIncomplete)
            HoursProblem.OVERLAP -> stringResource(R.string.hoursOverlap)
            null -> listOfNotNull(
                picked.value.ifEmpty { null }?.let { "${stringResource(R.string.hoursTag)} $it" },
                picked.unknown.ifEmpty { null }?.let { "${stringResource(R.string.hoursUnknown)}: ${it.joinToString(", ", transform = dayName)}" },
            ).joinToString("\n")
        }
        Text(result, Modifier.testTag("hoursResult").semantics { liveRegion = LiveRegionMode.Polite }, style = MaterialTheme.typography.bodySmall)
    }
}

/** The week as calendars show it where the phone is set to, then the public holidays. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DayChips(block: HoursBlock, i: Int, enabled: Boolean, dayName: (Int) -> String, onDays: (List<Int>) -> Unit) {
    val locale = LocalLocale.current.platformLocale
    val first = remember(locale) { WeekFields.of(locale).firstDayOfWeek.value - 1 }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        for (d in WEEKDAYS.map { (it + first) % 7 } + HOLIDAYS) {
            val name = if (d == HOLIDAYS) stringResource(R.string.publicHolidays) else DayOfWeek.of(d + 1).getDisplayName(TextStyle.FULL_STANDALONE, locale)
            FilterChip(
                selected = d in block.days,
                onClick = { onDays(if (d in block.days) block.days - d else block.days + d) },
                label = { Text(if (d == HOLIDAYS) name else dayName(d), Modifier.semantics { contentDescription = name }) },
                enabled = enabled,
                modifier = Modifier.testTag("hoursDay$i:$d"),
            )
        }
    }
}

@Composable
private fun TimeButton(label: Int, minutes: Int?, enabled: Boolean, modifier: Modifier, onPicked: (Int) -> Unit) {
    val context = LocalContext.current
    OutlinedButton(onClick = { pickMinutes(context, minutes, onPicked) }, modifier.heightIn(min = 48.dp), enabled = enabled) {
        Text("${stringResource(label)} ${minutes?.let { clockTime(context, it * 60_000L, ZoneOffset.UTC) } ?: "…"}")
    }
}

/** The system's clock dialog for a time of day, in minutes after midnight. */
private fun pickMinutes(context: Context, minutes: Int?, onPicked: (Int) -> Unit) {
    val at = minutes ?: (9 * 60)
    TimePickerDialog(context, { _, hour, minute -> onPicked(hour * 60 + minute) }, at / 60, at % 60, DateFormat.is24HourFormat(context)).show()
}
