package org.openwebmap.app.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.text.format.DateUtils
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.graphics.toColorInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.nav.Delay
import org.openwebmap.app.core.nav.DriveComparison
import org.openwebmap.app.core.nav.DriveSummary
import org.openwebmap.app.core.nav.StepTime
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.data.Prefs
import org.openwebmap.app.map.Sketch
import java.io.IOException
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToLong

/** The recorded drive on the screen (its panel). */
data class DriveUi(val summary: DriveSummary, val load: Load = Load.LOADING, val comparison: DriveComparison? = null)

private const val PLANNED_COLOR = "#6b7280"
private const val DRIVEN_COLOR = "#2563eb"

/** Less than this is as planned: the arrival is shown in minutes. */
private const val ON_TIME_S = 30

/** More points than a phone's chart is wide change nothing in it. */
private const val CHART_POINTS = 600

/** The planned route under what was driven. */
fun driveSketch(drive: DriveComparison): List<Sketch> = listOf(
    drive.planned to Sketch.Path(drive.planned, "drive", PLANNED_COLOR, 7f),
    drive.driven to Sketch.Path(drive.driven, "drive", DRIVEN_COLOR, 3.5f),
).filter { it.first.size > 1 }.map { it.second }

/** Settings → Navigation: the switch, and the way to what it recorded. */
@Composable
fun DriveSettings(vm: AppViewModel, prefs: Prefs) {
    SwitchRow(
        stringResource(R.string.driveRecord), prefs.recordDrives, Modifier.testTag("driveRecord"),
        hint = stringResource(R.string.driveRecordHint), onChange = vm::setRecordDrives,
    )
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = vm::openDrives).heightIn(min = 52.dp)
            .padding(horizontal = 16.dp, vertical = 4.dp).testTag("openDrives"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(R.string.drives), Modifier.weight(1f))
        OwmIcon(R.drawable.ic_chevron_right, null, size = 20.dp)
    }
}

@Composable
private fun lateness(vm: AppViewModel, lateS: Double): String = when {
    abs(lateS) < ON_TIME_S -> stringResource(R.string.driveOnTime)
    lateS > 0 -> stringResource(R.string.driveLater, formatDuration(lateS, vm.strings))
    else -> stringResource(R.string.driveEarlier, formatDuration(-lateS, vm.strings))
}

private fun startedAt(context: Context, at: Long): String =
    DateUtils.formatDateTime(context, at, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_ALL)

@Composable
fun DrivesPanel(vm: AppViewModel, drives: List<DriveSummary>?) {
    val context = LocalContext.current
    var deleteAll by rememberSaveable { mutableStateOf(false) }
    LazyColumn(Modifier.testTag("drivesPanel")) {
        item { PanelHeader(stringResource(R.string.drives), onBack = { vm.back() }) }
        if (drives == null) item { StatusRow(stringResource(R.string.loading), loading = true) }
        else if (drives.isEmpty()) item {
            Text(stringResource(R.string.drivesEmpty), Modifier.padding(16.dp).testTag("drivesEmpty"), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        items(drives.orEmpty(), key = { it.id }) { drive ->
            Row(
                Modifier.fillMaxWidth().clickable(role = Role.Button) { vm.openDrive(drive) }
                    .heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 6.dp).testTag("driveRow"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OwmIcon(drive.mode.icon, null, size = 22.dp, tint = MaterialTheme.colorScheme.primary)
                Column(Modifier.weight(1f).padding(start = 12.dp)) {
                    Text(drive.destination.orEmpty(), fontWeight = FontWeight.Medium, maxLines = 2)
                    Text(
                        listOfNotNull(startedAt(context, drive.startedAt), drive.lateS?.let { lateness(vm, it) }).joinToString(" · "),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        if (!drives.isNullOrEmpty()) item {
            TextButton(onClick = { deleteAll = true }, Modifier.padding(horizontal = 8.dp, vertical = 8.dp).testTag("drivesDeleteAll")) {
                Text(stringResource(R.string.driveDeleteAll))
            }
        }
    }
    if (deleteAll) {
        ConfirmDelete(stringResource(R.string.driveDeleteAllAsk), onDismiss = { deleteAll = false }) {
            deleteAll = false
            vm.deleteDrives()
        }
    }
}

/** One drive: what was planned beside what happened, where time was lost, and each step. */
@Composable
fun DrivePanel(vm: AppViewModel, drive: DriveUi) {
    val context = LocalContext.current
    val locale = Locale.forLanguageTag(vm.strings.locale)
    LazyColumn(Modifier.testTag("drivePanel")) {
        item {
            PanelHeader(drive.summary.destination.orEmpty(), onBack = { vm.back() })
            Text(
                startedAt(context, drive.summary.startedAt),
                Modifier.padding(horizontal = 16.dp),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        val comparison = drive.comparison
        if (drive.load == Load.ERROR) item {
            Text(stringResource(R.string.driveUnreadable), Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error)
        } else if (comparison == null) item {
            StatusRow(stringResource(R.string.loading), loading = true)
        } else {
            item { Overview(vm, comparison, locale) }
            if (comparison.delays.size > 1) item { DelayChart(vm, comparison) }
            if (comparison.steps.isNotEmpty()) item { Title(stringResource(R.string.driveSteps)) }
            items(comparison.steps) { StepRow(it, locale) }
        }
        if (drive.load != Load.LOADING) item { FileButtons(vm, drive.summary) }
    }
}

@Composable
private fun Overview(vm: AppViewModel, drive: DriveComparison, locale: Locale) {
    val context = LocalContext.current
    val summary = drive.summary
    // as guidance shows it: on the clock of the destination
    val zone = remember(drive) { drive.planned.lastOrNull()?.let(::zoneAt) ?: ZoneId.systemDefault() }
    Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag("driveOverview")) {
        summary.lateS?.let {
            Text(lateness(vm, it), Modifier.padding(bottom = 8.dp).testTag("driveLateness"), style = MaterialTheme.typography.titleMedium)
        }
        Row(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
            Text("", Modifier.weight(1f))
            ColumnHead(stringResource(R.string.drivePlanned), PLANNED_COLOR)
            ColumnHead(stringResource(R.string.driveActual), DRIVEN_COLOR)
        }
        Compared(stringResource(R.string.driveTime), formatDuration(drive.plannedS, vm.strings), drive.actualS?.let { formatDuration(it, vm.strings) })
        Compared(stringResource(R.string.driveArrival), localClock(context, summary.plannedArrival, zone), summary.arrival?.let { localClock(context, it, zone) })
        Compared(stringResource(R.string.driveDistance), displayDistance(drive.plannedM, locale), displayDistance(drive.drivenM, locale))
        val notes = listOfNotNull(
            stringResource(R.string.driveEndedEarly).takeIf { !summary.arrived },
            if (drive.standingS >= ON_TIME_S) stringResource(R.string.driveStanding, formatDuration(drive.standingS, vm.strings)) else null,
            if (drive.newRoutes > 0) stringResource(R.string.driveNewRoutes, drive.newRoutes) else null,
        )
        for (note in notes) {
            Text(note, Modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

private val VALUE_WIDTH = 96.dp

/** Of the minutes beside the chart. */
private val SCALE_WIDTH = 56.dp

/** With the colour its line has on the map. */
@Composable
private fun ColumnHead(text: String, color: String) {
    Row(Modifier.width(VALUE_WIDTH), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(width = 12.dp, height = 4.dp).background(Color(color.toColorInt())))
        Text(text, Modifier.padding(start = 4.dp), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun Compared(label: String, planned: String, actual: String?) {
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp).semantics(mergeDescendants = true) {}) {
        Text(label, Modifier.weight(1f))
        Text(planned, Modifier.width(VALUE_WIDTH), textAlign = TextAlign.End)
        Text(actual ?: "–", Modifier.width(VALUE_WIDTH), textAlign = TextAlign.End, fontWeight = FontWeight.SemiBold)
    }
}

/** "1:05", "1:02:10": steps differ by seconds. */
private fun stopwatch(seconds: Double): String {
    val s = seconds.roundToLong()
    return if (s < 3600) "%d:%02d".format(Locale.ROOT, s / 60, s % 60) else "%d:%02d:%02d".format(Locale.ROOT, s / 3600, s / 60 % 60, s % 60)
}

@Composable
private fun StepRow(step: StepTime, locale: Locale) {
    val difference = step.actualS - step.plannedS
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).semantics(mergeDescendants = true) {}.testTag("driveStep")) {
        Column(Modifier.weight(1f).padding(end = 8.dp)) {
            Text(step.text, style = MaterialTheme.typography.bodyMedium)
            Text(displayDistance(step.lengthM, locale), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Text(stopwatch(step.plannedS), Modifier.width(64.dp), textAlign = TextAlign.End)
        Column(Modifier.width(72.dp), horizontalAlignment = Alignment.End) {
            Text(stopwatch(step.actualS), fontWeight = FontWeight.SemiBold)
            Text(
                (if (difference < 0) "−" else "+") + stopwatch(abs(difference)),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/**
 * How late guidance expected to arrive, over the drive: it rises where time was lost. A finger on
 * it tells the moment, and a dot on the map the place.
 */
@Composable
private fun DelayChart(vm: AppViewModel, drive: DriveComparison) {
    val context = LocalContext.current
    val line = MaterialTheme.colorScheme.primary
    val grid = MaterialTheme.colorScheme.outlineVariant
    val crosshair = MaterialTheme.colorScheme.onSurfaceVariant
    val ring = MaterialTheme.colorScheme.surface
    val labels = MaterialTheme.typography.labelSmall.copy(color = crosshair)
    val measurer = rememberTextMeasurer()
    val scaleWidth = with(LocalDensity.current) { SCALE_WIDTH.toPx() }
    val points = remember(drive) {
        val every = drive.delays.size / CHART_POINTS + 1
        drive.delays.filterIndexed { i, _ -> i % every == 0 || i == drive.delays.lastIndex }
    }
    var hover by remember(drive) { mutableStateOf<Delay?>(null) }
    val from = points.first().at
    val spanMs = (points.last().at - from).coerceAtLeast(1)
    DisposableEffect(hover) {
        hover?.let { vm.setSketch("driveDelay", listOf(Sketch.Dot(it.where, "drive", DRIVEN_COLOR))) }
        onDispose { vm.setSketch("driveDelay", emptyList()) }
    }
    val told = hover ?: points.maxBy { abs(it.lateS) }
    val readout = "${clockTime(context, told.at)} · ${lateness(vm, told.lateS)}"
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("driveDelays")) {
        Text(stringResource(R.string.driveDelays), style = MaterialTheme.typography.titleSmall)
        Canvas(
            Modifier.fillMaxWidth().padding(top = 8.dp).height(112.dp)
                .semantics { contentDescription = readout }
                .chartTouch(
                    drive, points,
                    onMove = { x, width ->
                        if (width > scaleWidth) {
                            val at = from + ((x - scaleWidth) / (width - scaleWidth)).coerceIn(0f, 1f).times(spanMs).toLong()
                            hover = points.minBy { abs(it.at - at) }
                        }
                    },
                    onEnd = { hover = null },
                ),
        ) {
            // whole minutes, with the plan (0) always in it: a drive on time looks flat
            var high = maxOf(0, ceil(points.maxOf { it.lateS } / 60).toInt())
            var low = minOf(0, floor(points.minOf { it.lateS } / 60).toInt())
            if (high - low < 2) {
                high = maxOf(1, high)
                low = minOf(-1, low)
            }
            val left = SCALE_WIDTH.toPx()
            fun x(at: Long) = left + (at - from).toFloat() / spanMs * (size.width - left)
            fun y(minutes: Double) = ((high - minutes) / (high - low) * size.height).toFloat()
            var labelEnd = Float.NEGATIVE_INFINITY
            for (minutes in listOf(high, 0, low).distinct()) {
                val at = y(minutes.toDouble())
                drawLine(grid, Offset(left, at), Offset(size.width, at), (if (minutes == 0) 2 else 1).dp.toPx())
                val sign = if (minutes > 0) "+" else if (minutes < 0) "−" else ""
                val text = measurer.measure("$sign${abs(minutes)} ${vm.strings.minAbbr}", labels)
                val top = (at - text.size.height / 2).coerceIn(0f, size.height - text.size.height)
                // (the plan's line beside an edge of the scale: no room for both)
                if (top >= labelEnd) {
                    drawText(text, topLeft = Offset(0f, top))
                    labelEnd = top + text.size.height
                }
            }
            val path = Path()
            points.forEachIndexed { i, p -> if (i == 0) path.moveTo(x(p.at), y(p.lateS / 60)) else path.lineTo(x(p.at), y(p.lateS / 60)) }
            drawPath(path, line, style = Stroke(width = 2.dp.toPx()))
            hover?.let {
                val at = Offset(x(it.at), y(it.lateS / 60))
                drawLine(crosshair, Offset(at.x, 0f), Offset(at.x, size.height), strokeWidth = 1.dp.toPx())
                drawCircle(ring, radius = 6.dp.toPx(), center = at)
                drawCircle(line, radius = 4.dp.toPx(), center = at)
            }
        }
        Text(readout, Modifier.padding(top = 4.dp).testTag("driveReadout"), style = labels)
    }
}

@Composable
private fun FileButtons(vm: AppViewModel, drive: DriveSummary) {
    val context = LocalContext.current
    val resources = LocalResources.current
    val scope = rememberCoroutineScope()
    var delete by rememberSaveable { mutableStateOf(false) }
    var message by rememberSaveable { mutableStateOf<String?>(null) }
    val export = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        if (uri != null) scope.launch {
            val ok = withContext(Dispatchers.IO) {
                try {
                    context.contentResolver.openOutputStream(uri, "wt")?.use { vm.exportDrive(drive.id, it) } != null
                } catch (_: IOException) {
                    false
                } catch (_: SecurityException) {
                    false
                }
            }
            message = resources.getString(if (ok) R.string.timelineExported else R.string.exportFailed)
        }
    }
    val name = DateTimeFormatter.ofPattern("yyyy-MM-dd-HHmm", Locale.ROOT).format(Instant.ofEpochMilli(drive.startedAt).atZone(ZoneId.systemDefault()))
    HorizontalDivider(Modifier.padding(top = 8.dp))
    FlowRow(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedButton(
            onClick = {
                try {
                    export.launch("drive-$name.jsonl")
                } catch (_: ActivityNotFoundException) {
                    message = resources.getString(R.string.exportFailed)
                }
            },
            Modifier.testTag("driveExport"),
        ) { Text(stringResource(R.string.driveExport)) }
        TextButton(onClick = { delete = true }, Modifier.testTag("driveDelete")) { Text(stringResource(R.string.timelineDelete)) }
    }
    message?.let { Text(it, Modifier.padding(horizontal = 16.dp, vertical = 4.dp), style = MaterialTheme.typography.bodyMedium) }
    if (delete) {
        ConfirmDelete(stringResource(R.string.driveDeleteAsk), onDismiss = { delete = false }) {
            delete = false
            vm.deleteDrive()
        }
    }
}
