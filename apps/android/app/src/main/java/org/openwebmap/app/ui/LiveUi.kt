package org.openwebmap.app.ui

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import org.openwebmap.app.R
import org.openwebmap.app.core.live.LIVE_DURATIONS
import org.openwebmap.app.core.live.LiveShareState
import org.openwebmap.app.core.live.LiveStatus
import java.time.Instant

/*
 * Live location on the phone (web: live/LiveShare.tsx): starting a share in the settings, the
 * running share and a watched one as cards over the map.
 */

/** The time, ticking every 15 s, for "updated 2 min ago". */
@Composable
private fun tickingNow(vm: AppViewModel): Long {
    var now by remember { mutableLongStateOf(vm.now()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(15_000)
            now = vm.now()
        }
    }
    return now
}

private fun iso(ms: Long) = Instant.ofEpochMilli(ms).toString()

@Composable
private fun LiveCard(tag: String, content: @Composable () -> Unit) {
    Surface(
        Modifier.padding(start = 12.dp, end = 12.dp, top = 8.dp).fillMaxWidth().testTag(tag).semantics { liveRegion = LiveRegionMode.Polite },
        shape = RoundedCornerShape(16.dp),
        shadowElevation = 4.dp,
        color = MaterialTheme.colorScheme.surface,
    ) { content() }
}

@Composable
private fun LiveDot(on: Boolean) {
    Box(
        Modifier.size(10.dp).background(if (on) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline, CircleShape),
    )
}

/** The running (or stopping, or ended) share and a watched one, over the map. */
@Composable
fun LiveBanners(vm: AppViewModel) {
    // Keep updates to the watched share local to the banners. The map's search
    // bar and shortcuts have no need to observe the rest of the screen state.
    val ui by vm.ui.collectAsStateWithLifecycle()
    val share by vm.liveShare.collectAsStateWithLifecycle()
    share?.let { LiveShareCard(vm, it) }
    ui.liveView?.let { LiveViewCard(vm, it) }
}

@Composable
private fun LiveShareCard(vm: AppViewModel, share: LiveShareState) {
    val context = LocalContext.current
    val now = tickingNow(vm)
    val start by vm.liveStart.collectAsStateWithLifecycle()
    LiveCard("liveShareCard") {
        Column(Modifier.padding(start = 16.dp, end = 8.dp, top = 10.dp, bottom = 4.dp)) {
            when (share.status) {
                LiveStatus.STOPPING -> {
                    Text(stringResource(R.string.liveStopping), style = MaterialTheme.typography.titleSmall)
                    Text(stringResource(R.string.liveStoppingHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    androidx.compose.foundation.layout.Spacer(Modifier.size(8.dp))
                }
                LiveStatus.ENDED -> {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(stringResource(R.string.liveEnded), Modifier.weight(1f))
                        IconButton(onClick = vm::dismissLiveEnded) { OwmIcon(R.drawable.ic_close, stringResource(R.string.close)) }
                    }
                    when (start) {
                        LiveStart.FAILED -> Text(stringResource(R.string.liveFailed), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                        LiveStart.NO_LOCATION -> Text(stringResource(R.string.liveNoLocation), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                        else -> Unit
                    }
                    Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth()) {
                        TextButton(onClick = vm::shareLiveAgain, enabled = start != LiveStart.STARTING, modifier = Modifier.testTag("liveShareAgain")) {
                            OwmIcon(R.drawable.ic_share, null, size = 18.dp)
                            Text(stringResource(R.string.liveShareAgain), Modifier.padding(start = 8.dp))
                        }
                    }
                }
                else -> {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        LiveDot(share.status == LiveStatus.LIVE)
                        Text(
                            stringResource(R.string.liveSharing, clockTime(context, share.expiresAt)),
                            Modifier.padding(start = 10.dp),
                            style = MaterialTheme.typography.titleSmall,
                        )
                    }
                    Text(
                        when {
                            share.status == LiveStatus.NO_LOCATION -> stringResource(R.string.liveNoLocation)
                            share.lastSentAt != null -> stringResource(R.string.liveLastSent, formatAgo(iso(share.lastSentAt), now) ?: "")
                            else -> stringResource(R.string.liveWaiting)
                        },
                        Modifier.padding(start = 20.dp),
                        style = MaterialTheme.typography.bodySmall,
                        color = if (share.status == LiveStatus.NO_LOCATION) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth()) {
                        TextButton(
                            onClick = {
                                val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, share.url)
                                context.startActivity(Intent.createChooser(send, null))
                            },
                            modifier = Modifier.testTag("liveSendLink"),
                        ) {
                            OwmIcon(R.drawable.ic_share, null, size = 18.dp)
                            Text(stringResource(R.string.liveSendLink), Modifier.padding(start = 8.dp))
                        }
                        TextButton(onClick = vm::stopLive, modifier = Modifier.testTag("liveStop")) {
                            OwmIcon(R.drawable.ic_close, null, size = 18.dp)
                            Text(stringResource(R.string.liveStop), Modifier.padding(start = 8.dp))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun LiveViewCard(vm: AppViewModel, view: LiveViewUi) {
    val now = tickingNow(vm)
    LiveCard("liveViewCard") {
        Row(Modifier.padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            LiveDot(view.status == LiveViewStatus.LIVE)
            val position = view.position
            val text = when {
                view.status == LiveViewStatus.OTHER_SERVER -> stringResource(R.string.liveOtherServer)
                view.status == LiveViewStatus.ENDED -> stringResource(R.string.liveViewerEnded)
                view.status == LiveViewStatus.INVALID -> stringResource(R.string.liveViewerInvalid)
                position != null -> stringResource(R.string.liveViewerUpdated, formatAgo(iso(position.t), now) ?: "")
                else -> stringResource(R.string.liveViewerWaiting)
            }
            Column(Modifier.weight(1f).padding(start = 10.dp, top = 8.dp, bottom = 8.dp)) {
                Text(stringResource(R.string.liveLocation), style = MaterialTheme.typography.titleSmall)
                Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 3, overflow = TextOverflow.Ellipsis)
            }
            if (!view.following && position != null) {
                TextButton(onClick = vm::followLive, modifier = Modifier.testTag("liveFollow")) { Text(stringResource(R.string.recenter)) }
            }
            IconButton(onClick = vm::closeLive, modifier = Modifier.testTag("liveClose")) { OwmIcon(R.drawable.ic_close, stringResource(R.string.close)) }
        }
    }
}

/** "Share your live location" in the settings: how long, and start (web: `LiveShare`). */
@Composable
fun LiveShareSettings(vm: AppViewModel) {
    val share by vm.liveShare.collectAsStateWithLifecycle()
    val start by vm.liveStart.collectAsStateWithLifecycle()
    var minutes by rememberSaveable { mutableIntStateOf(60) }
    Column(Modifier.padding(horizontal = 16.dp).testTag("liveShareSettings")) {
        Text(stringResource(R.string.liveShareHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (share?.running == true || share?.status == LiveStatus.STOPPING) return@Column
        Text(stringResource(R.string.liveDuration), Modifier.padding(top = 8.dp), style = MaterialTheme.typography.labelMedium)
        Row(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            for (m in LIVE_DURATIONS) {
                FilterChip(
                    selected = minutes == m,
                    onClick = { minutes = m },
                    label = { Text(if (m < 60) "$m min" else "${m / 60} h") },
                    modifier = Modifier.testTag("liveDuration$m"),
                )
            }
        }
        Button(
            onClick = { vm.startLive(minutes) },
            enabled = start != LiveStart.STARTING,
            modifier = Modifier.padding(top = 4.dp).testTag("liveStart"),
        ) {
            OwmIcon(R.drawable.ic_share, null, size = 18.dp)
            Text(stringResource(R.string.liveStart), Modifier.padding(start = 8.dp))
        }
        when (start) {
            LiveStart.FAILED -> Text(stringResource(R.string.liveFailed), color = MaterialTheme.colorScheme.error)
            LiveStart.NO_LOCATION -> Text(stringResource(R.string.liveNoLocation), color = MaterialTheme.colorScheme.error)
            else -> Unit
        }
    }
}
