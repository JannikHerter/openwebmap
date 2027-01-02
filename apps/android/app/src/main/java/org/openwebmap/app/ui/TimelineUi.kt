package org.openwebmap.app.ui

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.openwebmap.app.R
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.core.timeline.Gap
import org.openwebmap.app.core.timeline.Segment
import org.openwebmap.app.core.timeline.Trip
import org.openwebmap.app.core.timeline.Visit
import org.openwebmap.app.core.timeline.summarize
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.data.Prefs
import java.io.IOException
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

/**
 * Settings → Timeline: the switch (with what it means, said before it records anything), the
 * day view, and deleting everything.
 */
@Composable
fun TimelineSettings(vm: AppViewModel, prefs: Prefs, requestLocation: () -> Unit) {
    var explain by rememberSaveable { mutableStateOf(false) }
    var deleteAll by rememberSaveable { mutableStateOf(false) }
    val recording by vm.timelineRecording.collectAsStateWithLifecycle()
    SwitchRow(stringResource(R.string.timelineRecord), prefs.timeline, hint = stringResource(R.string.timelineRecordHint)) { on ->
        if (on) explain = true else vm.setTimeline(false)
    }
    if (prefs.timeline && !recording) {
        Text(
            stringResource(R.string.timelineNotRunning),
            Modifier.padding(horizontal = 16.dp).testTag("timelineNotRunning"),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
        )
    }
    if (prefs.timeline && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ResumeRow(vm)
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button) { vm.openTimeline() }.heightIn(min = 52.dp)
            .padding(horizontal = 16.dp, vertical = 4.dp).testTag("openTimeline"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(R.string.timelineOpen), Modifier.weight(1f))
        OwmIcon(R.drawable.ic_chevron_right, null, size = 20.dp)
    }
    TextButton(onClick = { deleteAll = true }, Modifier.padding(horizontal = 8.dp).testTag("timelineDeleteAll")) {
        Text(stringResource(R.string.timelineDeleteAll))
    }
    if (explain) {
        // what Android's dialog doesn't say: all day, also with the app closed, only on this phone
        AlertDialog(
            onDismissRequest = { explain = false },
            title = { Text(stringResource(R.string.timelineRecord)) },
            text = { Text(stringResource(R.string.timelineDisclosure)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        explain = false
                        if (vm.hasPreciseLocation) vm.setTimeline(true)
                        else {
                            vm.timelineAfterAccess()
                            requestLocation()
                        }
                    },
                    modifier = Modifier.testTag("timelineConfirm"),
                ) { Text(stringResource(R.string.timelineTurnOn)) }
            },
            dismissButton = { TextButton(onClick = { explain = false }) { Text(stringResource(R.string.cancel)) } },
            modifier = Modifier.testTag("timelineDisclosure"),
        )
    }
    if (deleteAll) {
        ConfirmDelete(stringResource(R.string.timelineDeleteAllAsk), onDismiss = { deleteAll = false }) {
            deleteAll = false
            vm.deleteTimelineAll()
        }
    }
}

/**
 * "Resume after a restart": location "all the time", which only the user can give (on Android 11+
 * in the system settings, where the request leads). Asked for after saying why (Play's
 * prominent disclosure); taken back in the app's system settings.
 */
@RequiresApi(Build.VERSION_CODES.Q)
@Composable
private fun ResumeRow(vm: AppViewModel) {
    val context = LocalContext.current
    var granted by remember { mutableStateOf(vm.timelineResumes) }
    var explain by rememberSaveable { mutableStateOf(false) }
    // back from the system settings: what was chosen there
    LifecycleResumeEffect(Unit) {
        granted = vm.timelineResumes
        onPauseOrDispose { }
    }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted = vm.timelineResumes }
    SwitchRow(
        stringResource(R.string.timelineResume),
        granted,
        Modifier.testTag("timelineResume"),
        hint = stringResource(if (granted) R.string.timelineResumeOn else R.string.timelineResumeHint),
    ) { on ->
        if (on) explain = true
        else runCatching {
            context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
        }
    }
    if (explain) {
        AlertDialog(
            onDismissRequest = { explain = false },
            title = { Text(stringResource(R.string.timelineResume)) },
            text = { Text(stringResource(R.string.timelineResumeAsk)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        explain = false
                        ask.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                    },
                    modifier = Modifier.testTag("timelineResumeConfirm"),
                ) { Text(stringResource(R.string.timelineResumeGo)) }
            },
            dismissButton = { TextButton(onClick = { explain = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

@Composable
internal fun ConfirmDelete(question: String, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        text = { Text(question) },
        confirmButton = { TextButton(onClick = onConfirm, Modifier.testTag("timelineDeleteConfirm")) { Text(stringResource(R.string.timelineDelete)) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
    )
}

/** One day: the places and trips in order, what they add up to, export and delete. */
@Composable
fun TimelinePanel(vm: AppViewModel, day: TimelineDay, prefs: Prefs) {
    val context = LocalContext.current
    val resources = LocalResources.current
    val scope = rememberCoroutineScope()
    val locale = Locale.forLanguageTag(vm.strings.locale)
    val recording by vm.timelineRecording.collectAsStateWithLifecycle()
    var deleteDay by rememberSaveable { mutableStateOf(false) }
    var message by rememberSaveable { mutableStateOf<String?>(null) }

    fun write(uri: Uri?, body: (java.io.Writer) -> Unit) {
        if (uri == null) return
        scope.launch {
            val ok = withContext(Dispatchers.IO) {
                try {
                    context.contentResolver.openOutputStream(uri, "wt")?.bufferedWriter()?.use(body) != null
                } catch (_: IOException) {
                    false
                } catch (_: SecurityException) {
                    false
                } catch (_: android.database.SQLException) {
                    false
                }
            }
            message = resources.getString(if (ok) R.string.timelineExported else R.string.exportFailed)
        }
    }
    val gpx = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/gpx+xml")) { write(it) { w -> w.write(vm.timelineGpx()) } }
    val geojson = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/geo+json")) { write(it) { w -> w.write(vm.timelineGeoJson()) } }
    val all = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/gpx+xml")) { write(it, vm::timelineAllGpx) }
    fun launch(start: () -> Unit) = try {
        start()
    } catch (_: ActivityNotFoundException) {
        message = resources.getString(R.string.exportFailed)
    }

    Column(Modifier.verticalScroll(rememberScrollState()).testTag("timelinePanel")) {
        PanelHeader(stringResource(R.string.timeline), onBack = { vm.back() })
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { vm.timelineStep(-1) }, Modifier.testTag("timelinePrev")) {
                OwmIcon(R.drawable.ic_chevron_left, stringResource(R.string.timelinePrevDay))
            }
            Text(
                dayTitle(day.day, locale, stringResource(R.string.timelineToday)),
                Modifier.weight(1f).testTag("timelineDate"),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            IconButton(onClick = { vm.timelineStep(1) }, enabled = day.day.isBefore(LocalDate.now()), modifier = Modifier.testTag("timelineNext")) {
                OwmIcon(R.drawable.ic_chevron_right, stringResource(R.string.timelineNextDay))
            }
        }
        Text(
            stringResource(if (recording) R.string.timelineOnPhone else if (prefs.timeline) R.string.timelineNotRunning else R.string.timelineOff),
            Modifier.padding(horizontal = 16.dp),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        when (day.load) {
            Load.LOADING, Load.IDLE -> StatusRow(stringResource(R.string.loading), loading = true)
            Load.ERROR -> Text(stringResource(R.string.timelineUnreadable), Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error)
            Load.DONE -> if (day.segments.isEmpty()) {
                Text(stringResource(R.string.timelineEmpty), Modifier.padding(16.dp).testTag("timelineEmpty"), color = MaterialTheme.colorScheme.onSurfaceVariant)
            } else {
                val summary = summarize(day.segments)
                Text(
                    listOf(
                        resources.getQuantityString(R.plurals.timelinePlaces, summary.visits, summary.visits),
                        displayDistance(summary.totalDistanceM, locale),
                        if (summary.movingMs == 0L) "0 ${vm.strings.minAbbr}" else formatDuration(summary.movingMs / 1000.0, vm.strings),
                    ).joinToString(" · "),
                    Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag("timelineSummary"),
                    style = MaterialTheme.typography.bodyMedium,
                )
                HorizontalDivider()
                for (s in day.segments) SegmentRow(vm, s, day, locale)
            }
        }
        if (day.load == Load.DONE) {
            FlowRow(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (day.segments.isNotEmpty()) {
                    OutlinedButton(onClick = { launch { gpx.launch("timeline-${day.day}.gpx") } }, Modifier.testTag("timelineGpx")) { Text("GPX") }
                    OutlinedButton(onClick = { launch { geojson.launch("timeline-${day.day}.geojson") } }, Modifier.testTag("timelineGeoJson")) { Text("GeoJSON") }
                }
                // also for a day of a single position, which makes no visit or trip
                TextButton(onClick = { deleteDay = true }, Modifier.testTag("timelineDeleteDay")) { Text(stringResource(R.string.timelineDeleteDay)) }
            }
        }
        TextButton(onClick = { launch { all.launch("timeline-all.gpx") } }, Modifier.padding(horizontal = 8.dp).testTag("timelineExportAll")) {
            Text(stringResource(R.string.timelineExportAll))
        }
        message?.let { Text(it, Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodyMedium) }
        if (!prefs.timeline) {
            Button(onClick = { vm.openSettings() }, Modifier.padding(16.dp)) { Text(stringResource(R.string.timelineSwitchOn)) }
        }
        Gap(16.dp)
    }
    if (deleteDay) {
        ConfirmDelete(stringResource(R.string.timelineDeleteDayAsk), onDismiss = { deleteDay = false }) {
            deleteDay = false
            vm.deleteTimelineDay()
        }
    }
}

@Composable
private fun SegmentRow(vm: AppViewModel, s: Segment, day: TimelineDay, locale: Locale) {
    val context = LocalContext.current
    val times = "${clockTime(context, s.startMs)} – ${clockTime(context, s.endMs)}"
    val duration = formatDuration(s.durationMs / 1000.0, vm.strings)
    val (icon, title, detail) = when (s) {
        is Visit -> {
            val name = day.names[s.startMs]
            val title = when (name?.label) {
                PlaceLabel.HOME -> stringResource(R.string.home)
                PlaceLabel.WORK -> stringResource(R.string.work)
                null -> name?.name ?: "%.5f, %.5f".format(Locale.ROOT, s.center.lat, s.center.lon)
            }
            Triple(if (name?.label == PlaceLabel.HOME) R.drawable.ic_home else if (name?.label == PlaceLabel.WORK) R.drawable.ic_work else R.drawable.ic_pin, title, "$times · $duration")
        }
        is Trip -> Triple(s.mode.icon, stringResource(s.mode.label), "$times · ${displayDistance(s.distanceM, locale)} · $duration")
        is Gap -> Triple(R.drawable.ic_clock, stringResource(R.string.timelineGap), "$times · $duration")
    }
    val selected = day.selected == s.startMs
    Row(
        Modifier.fillMaxWidth().clickable(enabled = s !is Gap, role = Role.Button) { vm.timelineSelect(s) }
            .heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 6.dp).testTag("timelineRow"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        OwmIcon(icon, null, size = 22.dp, tint = if (s is Gap) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.primary)
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Text(title, fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium, maxLines = 2)
            Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            // no name on the phone: the user may ask the server, for this one place
            if (s is Visit && s.startMs in day.looked && day.names[s.startMs] == null) {
                TextButton(
                    onClick = { vm.timelineLookUp(s) },
                    enabled = s.startMs !in day.asking,
                    contentPadding = PaddingValues(0.dp),
                    modifier = Modifier.testTag("timelineLookUp"),
                ) { Text(stringResource(R.string.timelineLookUp)) }
            }
        }
    }
}

private fun dayTitle(day: LocalDate, locale: Locale, today: String): String =
    if (day == LocalDate.now()) today
    else day.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL).withLocale(locale))
