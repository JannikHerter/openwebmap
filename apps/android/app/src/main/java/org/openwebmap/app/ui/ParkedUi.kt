package org.openwebmap.app.ui

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedIconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlinx.coroutines.delay
import org.openwebmap.app.R
import org.openwebmap.app.core.nav.MAX_PARKED_NOTE
import org.openwebmap.app.core.nav.ParkedCar
import org.openwebmap.app.core.nav.endOnClock
import org.openwebmap.app.core.nav.nextTime
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.core.text.placeShareText
import java.time.ZoneId

/** What a ticket or a parking disc often allows, in minutes (web: ParkedCard's DURATIONS). */
private val DURATIONS = listOf(30, 60, 120)

/** How long before the end to remind, on top of the walk back. */
private val SPARE = listOf(5, 10, 20, 30)

/**
 * The parked car's own card, not a place card: that one asks our server for photos, weather and
 * reviews around the spot. Here nothing leaves the phone until the user asks for the way back
 * (web: parking/ParkedCard.tsx).
 */
@Composable
internal fun ParkedPanel(vm: AppViewModel, car: ParkedCar?, moving: Boolean, serverUrl: String) {
    val context = LocalContext.current
    val zone = ZoneId.systemDefault()
    Column(Modifier.verticalScroll(rememberScrollState()).testTag("parkedPanel")) {
        PanelHeader(stringResource(R.string.parkedCar), onBack = { vm.back() })
        if (car == null) {
            // driven off, said on the reminder while the card was open
            Text(stringResource(R.string.parkedNone), Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            return@Column
        }
        var now by remember { mutableLongStateOf(vm.now()) }
        LaunchedEffect(car) {
            while (true) {
                now = vm.now()
                delay(NOW_MS)
            }
        }
        Text(
            stringResource(R.string.parkedSince, clockSpan(context, car.atMs, zone, now = now)),
            Modifier.padding(horizontal = 16.dp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        ParkedActions(vm, car, moving, serverUrl)
        if (moving) MoveCar(vm)
        ParkedNote(vm, car)
        ParkedEnd(vm, car, now, zone)
        Text(
            stringResource(R.string.parkedPrivate),
            Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun ParkedActions(vm: AppViewModel, car: ParkedCar, moving: Boolean, serverUrl: String) {
    val context = LocalContext.current
    val name = stringResource(R.string.parkedCar)
    val border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Button(onClick = { vm.walkToCar() }, Modifier.testTag("walkToCar")) {
            OwmIcon(R.drawable.ic_walk, null, size = 18.dp)
            Text(stringResource(R.string.parkedWalkBack), Modifier.padding(start = 8.dp))
        }
        OutlinedButton(onClick = { vm.setMovingParked(!moving) }, Modifier.testTag("moveParked"), border = border) {
            OwmIcon(R.drawable.ic_pin, null, size = 18.dp)
            Text(stringResource(R.string.parkedMove), Modifier.padding(start = 8.dp))
        }
        OutlinedButton(onClick = { vm.forgetParking() }, Modifier.testTag("forgetParking"), border = border) {
            OwmIcon(R.drawable.ic_close, null, size = 18.dp)
            Text(stringResource(R.string.forgetParking), Modifier.padding(start = 8.dp))
        }
        OutlinedIconButton(
            onClick = {
                val text = placeShareText(serverUrl, parkedPlace(car, name, ""))
                context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null))
            },
            Modifier.size(40.dp),
            border = border,
        ) { OwmIcon(R.drawable.ic_share, stringResource(R.string.share), size = 18.dp) }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MoveCar(vm: AppViewModel) {
    Column(Modifier.padding(horizontal = 16.dp)) {
        Text(stringResource(R.string.parkedMoveHint), Modifier.testTag("moveHint"))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            AssistChip(
                onClick = { if (vm.moveParkedToMe()) vm.setMovingParked(false) },
                label = { Text(stringResource(R.string.parkedMoveToMe)) },
                leadingIcon = { OwmIcon(R.drawable.ic_locate, null, size = 18.dp) },
                modifier = Modifier.testTag("moveToMe"),
            )
            AssistChip(onClick = { vm.setMovingParked(false) }, label = { Text(stringResource(R.string.done)) }, modifier = Modifier.testTag("moveDone"))
        }
    }
}

@Composable
private fun ParkedNote(vm: AppViewModel, car: ParkedCar) {
    val focus = LocalFocusManager.current
    // (another car: another note)
    var note by rememberSaveable(car.atMs) { mutableStateOf(car.note.orEmpty()) }
    OutlinedTextField(
        value = note,
        onValueChange = { text ->
            note = text.take(MAX_PARKED_NOTE)
            vm.editParked { it.copy(note = note.ifBlank { null }) }
        },
        label = { Text(stringResource(R.string.placeNote)) },
        placeholder = { Text(stringResource(R.string.parkedNoteExample)) },
        singleLine = true,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { focus.clearFocus() }),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag("parkedNote"),
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ParkedEnd(vm: AppViewModel, car: ParkedCar, now: Long, zone: ZoneId) {
    val context = LocalContext.current
    val until = car.untilMs
    fun endAt(ms: Long?) = vm.editParked { it.copy(untilMs = ms) }
    Column(Modifier.padding(horizontal = 16.dp).padding(top = 16.dp)) {
        Heading(stringResource(R.string.parkedEnds))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (minutes in DURATIONS) {
                AssistChip(
                    onClick = { endAt(vm.now() + minutes * MINUTE_MS) },
                    label = { Text(stringResource(R.string.parkedIn, formatDuration(minutes * 60.0, vm.strings))) },
                    modifier = Modifier.testTag("endIn$minutes"),
                )
            }
            AssistChip(
                onClick = { pickTime(context, until, zone) { endAt(endOnClock(it, until, vm.now(), zone)) } },
                label = { Text(until?.let { stringResource(R.string.parkedUntil, clockTime(context, it)) } ?: stringResource(R.string.parkedPickTime)) },
                leadingIcon = { OwmIcon(R.drawable.ic_clock, null, size = 18.dp) },
                modifier = Modifier.testTag("endTime"),
            )
            if (until != null) {
                // for days in a car park (a day before today: the next time it is that late)
                AssistChip(
                    onClick = { pickDate(context, until, zone) { endAt(nextTime(it, vm.now(), zone)) } },
                    label = { Text(mediumDate(context, until, zone)) },
                    modifier = Modifier.testTag("endDate"),
                )
                IconButton(onClick = { endAt(null) }, Modifier.testTag("noEnd")) {
                    OwmIcon(R.drawable.ic_close, stringResource(R.string.parkedNoEnd), size = 18.dp)
                }
            }
        }
        if (until == null) return@Column
        if (until <= now) {
            Text(
                stringResource(R.string.parkedEnded, clockSpan(context, until, zone, now = now)),
                Modifier.testTag("parkedLeft"),
                color = MaterialTheme.colorScheme.error,
                fontWeight = FontWeight.SemiBold,
            )
            return@Column
        }
        Text(
            stringResource(R.string.parkedLeft, formatDuration((until - now) / 1000.0, vm.strings)),
            Modifier.testTag("parkedLeft"),
            fontWeight = FontWeight.SemiBold,
        )
        Reminder(vm, car, now, zone)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ColumnScope.Reminder(vm: AppViewModel, car: ParkedCar, now: Long, zone: ZoneId) {
    val context = LocalContext.current
    val at = car.remindAtMs ?: return
    Heading(stringResource(R.string.parkedRemind), Modifier.padding(top = 12.dp))
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for (minutes in SPARE) {
            FilterChip(
                selected = car.spareMin == minutes,
                onClick = { vm.editParked { it.copy(spareMin = minutes) } },
                label = { Text(stringResource(R.string.parkedRemindBefore, formatDuration(minutes * 60.0, vm.strings))) },
                modifier = Modifier.testTag("spare$minutes"),
            )
        }
    }
    // both can change in Android's settings, where the buttons lead
    var allowed by remember { mutableStateOf(vm.parkingReminder.allowed()) }
    var onTheMinute by remember { mutableStateOf(vm.parkingReminder.onTheMinute()) }
    LifecycleResumeEffect(Unit) {
        allowed = vm.parkingReminder.allowed()
        onTheMinute = vm.parkingReminder.onTheMinute()
        onPauseOrDispose { }
    }
    if (!allowed) {
        Problem(stringResource(R.string.parkedNotAllowed), "notificationsOff") {
            context.openSettings(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
        }
        return
    }
    Text(
        if (at <= now) stringResource(R.string.parkedRemindNow) else stringResource(R.string.parkedRemindAt, clockSpan(context, at, zone, now = now)),
        Modifier.testTag("remindAt"),
        fontWeight = FontWeight.SemiBold,
    )
    Text(
        if (car.walkMin > 0) stringResource(R.string.parkedWalkCounted, car.walkMin.toString()) else stringResource(R.string.parkedWalkUnknown),
        Modifier.testTag("walkCounted"),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    if (!onTheMinute && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        Problem(stringResource(R.string.parkedInexact), "exactAlarmsOff") {
            context.openSettings(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.fromParts("package", context.packageName, null)))
        }
    }
}

private fun Context.openSettings(intent: Intent) {
    runCatching { startActivity(intent) }
}

@Composable
private fun Heading(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        modifier.semantics { heading() },
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

/** What keeps the reminder from coming, or from coming in time, and the button to Android's setting. */
@Composable
private fun Problem(text: String, tag: String, onAllow: () -> Unit) {
    Row(Modifier.testTag(tag), verticalAlignment = Alignment.CenterVertically) {
        Text(text, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
        TextButton(onClick = onAllow) { Text(stringResource(R.string.parkedAllow)) }
    }
}

private const val MINUTE_MS = 60_000L

/** How often the minutes left are counted again. */
private const val NOW_MS = 15_000L
