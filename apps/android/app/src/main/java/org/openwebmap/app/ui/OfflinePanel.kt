package org.openwebmap.app.ui

import android.text.format.Formatter
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.openwebmap.app.R
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.data.OfflineDownload
import org.openwebmap.app.data.Prefs

/** The regions on this phone and the ones to be had: download, update, delete. */
@Composable
internal fun OfflinePanel(vm: AppViewModel, ui: UiState, prefs: Prefs) {
    val context = LocalContext.current
    val installed by vm.offlineRegions.collectAsStateWithLifecycle()
    val download by vm.offlineDownload.collectAsStateWithLifecycle()
    val begun by vm.offlineBegun.collectAsStateWithLifecycle()
    fun size(bytes: Long): String = Formatter.formatShortFileSize(context, bytes)

    Column(Modifier.verticalScroll(rememberScrollState()).testTag("offlinePanel")) {
        PanelHeader(stringResource(R.string.offlineMaps), onBack = { vm.back() })
        Text(
            stringResource(R.string.offlineWhat),
            Modifier.padding(horizontal = 16.dp),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        SwitchRow(stringResource(R.string.offlineMode), prefs.offline, stringResource(R.string.offlineModeHint)) { vm.setOfflineMode(it) }

        download?.let { DownloadRow(it, ::size, onCancel = vm::cancelDownload, onRetry = { vm.downloadRegion(it.region) }) }

        Title(stringResource(R.string.offlineInstalled))
        if (installed.isEmpty()) {
            Text(stringResource(R.string.offlineNoneInstalled), Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        for (region in installed) {
            // the server has a newer build of it
            val newer = ui.offlineAvailable?.firstOrNull { it.id == region.id && it.built != region.built }
            RegionRow(region.name, size(region.bytes), "installed-${region.id}") {
                if (newer != null && download == null) {
                    TextButton(onClick = { vm.downloadRegion(newer) }) { Text(stringResource(R.string.offlineUpdate)) }
                }
                IconButton(onClick = { vm.deleteRegion(region.id) }, Modifier.testTag("delete-${region.id}")) {
                    OwmIcon(R.drawable.ic_trash, stringResource(R.string.offlineDelete, region.name))
                }
            }
        }

        Title(stringResource(R.string.offlineAvailable))
        val available = ui.offlineAvailable
        when {
            ui.offlineLoad == Load.LOADING -> StatusRow(stringResource(R.string.loading), loading = true)
            available == null -> StatusRow(stringResource(R.string.offlineListFailed), onRetry = vm::loadOfflineRegions)
            available.isEmpty() -> StatusRow(stringResource(R.string.offlineNoRegions))
            else -> {
                for (region in available.filter { r -> installed.none { it.id == r.id } }) {
                    // a download of it that was stopped: how much is there, to go on from or to throw away
                    val there = begun[region.id]?.takeIf { download?.region?.id != region.id }
                    val detail = if (there == null) size(region.bytes) else stringResource(R.string.offlineBegun, size(there), size(region.bytes))
                    RegionRow(region.name, detail, "available-${region.id}") {
                        if (there != null) {
                            IconButton(onClick = { vm.deleteRegion(region.id) }, Modifier.testTag("discard-${region.id}")) {
                                OwmIcon(R.drawable.ic_trash, stringResource(R.string.offlineDiscard, region.name))
                            }
                        }
                        TextButton(
                            onClick = { vm.downloadRegion(region) },
                            Modifier.testTag("download-${region.id}"),
                            // one at a time
                            enabled = download == null || download?.problem != null,
                        ) { Text(stringResource(if (there != null) R.string.offlineContinue else R.string.offlineDownload)) }
                    }
                }
                Text(
                    stringResource(R.string.offlineKeepOpen),
                    Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Gap(24.dp)
    }
}

@Composable
private fun RegionRow(name: String, size: String, tag: String, actions: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = 16.dp, end = 8.dp).testTag(tag), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(name)
            Text(size, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        actions()
    }
}

@Composable
private fun DownloadRow(download: OfflineDownload, size: (Long) -> String, onCancel: () -> Unit, onRetry: () -> Unit) {
    val total = download.region.bytes.coerceAtLeast(1)
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("offlineDownload")) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(download.region.name)
                Text(
                    when (download.problem) {
                        OfflineDownload.Problem.FAILED -> stringResource(R.string.offlineFailed)
                        OfflineDownload.Problem.NO_SPACE -> stringResource(R.string.offlineNoSpace)
                        null -> stringResource(R.string.offlineDownloading, size(download.doneBytes), size(download.region.bytes))
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = if (download.problem != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (download.problem == OfflineDownload.Problem.FAILED) TextButton(onClick = onRetry) { Text(stringResource(R.string.offlineDownload)) }
            TextButton(onClick = onCancel) { Text(stringResource(R.string.offlineCancel)) }
        }
        if (download.problem == null) {
            LinearProgressIndicator(progress = { (download.doneBytes.toFloat() / total).coerceIn(0f, 1f) }, Modifier.fillMaxWidth().padding(top = 6.dp))
        }
    }
}
