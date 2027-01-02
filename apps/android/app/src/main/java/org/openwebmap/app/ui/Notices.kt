package org.openwebmap.app.ui

import android.text.format.DateUtils
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.api.TransitNotice
import java.time.ZoneId

/*
 * Service notices of rides and stops (web: transit/Notices.tsx). Which ones apply, and which are
 * general, the transit service decides (apps/transit/src/notices.ts).
 */

/** The service cuts texts at 1,500 characters; one that doesn't isn't ours. */
private const val MAX_NOTICE = 2_000
private const val PERIOD = DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_ABBREV_MONTH

private val TransitNotice.whole: String get() = listOfNotNull(title, text).joinToString(" ").take(MAX_NOTICE)

/** When it applies, on the clock of the stop. */
@Composable
private fun periodOf(notice: TransitNotice, zone: ZoneId): String? {
    val context = LocalContext.current
    val from = notice.from?.let { localDateTime(context, it, PERIOD, zone) }
    val until = notice.until?.let { localDateTime(context, it, PERIOD, zone) }
    return when {
        from != null && until != null -> "$from – $until"
        from != null -> stringResource(R.string.noticeSince, from)
        until != null -> stringResource(R.string.noticeUntil, until)
        else -> null
    }
}

/** A notice in two lines at most; a tap shows the whole text and when it applies. */
@Composable
internal fun Notice(notice: TransitNotice, zone: ZoneId, modifier: Modifier = Modifier) {
    var open by remember(notice) { mutableStateOf(false) }
    val color = if (notice.general) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.tertiary
    Row(
        modifier.fillMaxWidth().testTag("notice").clickable(role = Role.Button) { open = !open }.padding(vertical = 6.dp),
        verticalAlignment = Alignment.Top,
    ) {
        OwmIcon(if (notice.general) R.drawable.ic_info else R.drawable.ic_warning, null, size = 16.dp, tint = color)
        Column(Modifier.padding(start = 8.dp)) {
            Text(
                if (open) notice.title.take(MAX_NOTICE) else notice.whole,
                style = MaterialTheme.typography.bodyMedium,
                color = color,
                maxLines = if (open) Int.MAX_VALUE else 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (open) {
                notice.text?.let { Text(it.take(MAX_NOTICE), Modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodyMedium) }
                periodOf(notice, zone)?.let {
                    Text(it, Modifier.padding(top = 4.dp), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}

/** Each once: at a change both rides have what is about the stop. */
private fun List<TransitNotice>.once() = distinctBy { it.title to it.text }

/** What concerns many lines (a holiday timetable), once for all of them and out of the way. */
@Composable
internal fun GeneralNotices(notices: List<TransitNotice>, zone: ZoneId, modifier: Modifier = Modifier) {
    val once = notices.filter { it.general }.once()
    if (once.size < 2) {
        once.forEach { Notice(it, zone, modifier) }
        return
    }
    var open by remember { mutableStateOf(false) }
    Column(modifier) {
        Row(
            Modifier.fillMaxWidth().testTag("generalNotices").clickable(role = Role.Button) { open = !open }.padding(vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OwmIcon(R.drawable.ic_info, null, size = 16.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(
                stringResource(R.string.generalNotices, once.size.toString()),
                Modifier.padding(start = 8.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (open) once.forEach { Notice(it, zone, Modifier.padding(start = 16.dp)) }
    }
}

/** One line for a row of a list: the notice about it that matters most, and how many more. */
@Composable
internal fun NoticeLine(notices: List<TransitNotice>, modifier: Modifier = Modifier) {
    val own = notices.filter { !it.general }.once()
    val first = own.firstOrNull() ?: return
    val style = MaterialTheme.typography.labelMedium
    val color = MaterialTheme.colorScheme.tertiary
    Row(modifier.testTag("noticeLine"), verticalAlignment = Alignment.CenterVertically) {
        OwmIcon(R.drawable.ic_warning, null, size = 14.dp, tint = color)
        Text(first.whole, Modifier.weight(1f, fill = false).padding(horizontal = 4.dp), style = style, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (own.size > 1) Text("+${own.size - 1}", style = style, color = color)
    }
}
