package org.openwebmap.app.ui

import android.text.format.DateFormat
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.isZoneKnown
import org.openwebmap.app.core.geo.minutesAhead
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.text.AppStrings
import org.openwebmap.app.core.text.SocialLink
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.core.text.hoursChecked
import java.time.Instant
import java.time.YearMonth
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs

private const val MINUTE_MS = 60_000L

/** "14:05 local time · 1 h behind you", only where the clocks show another time than the phone's (web: PlaceLocalTime.tsx). */
@Composable
internal fun PlaceLocalTime(at: LngLat, strings: AppStrings, clock: () -> Long) {
    if (!isZoneKnown(at)) return
    val zone = remember(at) { zoneAt(at) }
    var now by remember(zone) { mutableLongStateOf(clock()) }
    val ahead = minutesAhead(now, zone)
    if (ahead == 0) return
    // from the start again when the app comes back to the screen
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(zone, owner) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                now = clock()
                delay(MINUTE_MS - now % MINUTE_MS)
            }
        }
    }
    val span = formatDuration(abs(ahead) * 60.0, strings)
    Text(
        "${localClock(LocalContext.current, now, zone)} · ${stringResource(if (ahead > 0) R.string.aheadOfYou else R.string.behindYou, span)}",
        Modifier.testTag("placeLocalTime"),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )
}

/** "Last checked: September 2026" under the opening hours, when that says something. */
@Composable
internal fun HoursChecked(tags: Map<String, String>, locale: Locale, now: Long) {
    val month = remember(tags) { hoursChecked(tags, YearMonth.from(Instant.ofEpochMilli(now).atZone(ZoneOffset.UTC))) } ?: return
    val format = remember(locale) { DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, "yMMMM"), locale) }
    Text(
        stringResource(R.string.hoursChecked, format.format(month)),
        Modifier.padding(start = 56.dp, end = 16.dp, bottom = 8.dp).testTag("hoursChecked"),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodySmall,
    )
}

/** Its Instagram and Facebook pages in one row; opened in the browser, only on a tap. */
@Composable
internal fun SocialRow(links: List<SocialLink>) {
    if (links.isEmpty()) return
    val context = LocalContext.current
    Row(Modifier.padding(start = 16.dp, end = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        OwmIcon(R.drawable.ic_globe, null)
        for (link in links) {
            Text(
                link.name,
                Modifier.clickable(role = Role.Button) { openPage(context, link.url) }
                    .heightIn(min = 48.dp).wrapContentHeight().padding(start = 16.dp),
                color = MaterialTheme.colorScheme.primary,
            )
        }
    }
}
