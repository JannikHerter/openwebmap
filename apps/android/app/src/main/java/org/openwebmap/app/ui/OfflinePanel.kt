package org.openwebmap.app.ui

import android.text.format.Formatter
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import org.openwebmap.app.R
import org.openwebmap.app.core.api.countryName
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.offline.AREA_KEEP_MS
import org.openwebmap.app.core.offline.OfflineBox
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.RouteArea
import org.openwebmap.app.core.offline.offlineCountries
import org.openwebmap.app.core.offline.offlineRegionName
import org.openwebmap.app.data.OfflineDownload
import org.openwebmap.app.data.Prefs
import org.openwebmap.app.data.scheduled

/** The regions on this phone and the ones to be had: download, update, delete. */
@Composable
internal fun OfflinePanel(vm: AppViewModel, ui: UiState, prefs: Prefs) {
    val context = LocalContext.current
    val language = stringResource(R.string.languageCode)
    val installed by vm.offlineRegions.collectAsStateWithLifecycle()
    val areas by vm.routeAreas.collectAsStateWithLifecycle()
    val download by vm.offlineDownload.collectAsStateWithLifecycle()
    val begun by vm.offlineBegun.collectAsStateWithLifecycle()
    val begunElsewhere by vm.offlineBegunElsewhere.collectAsStateWithLifecycle()
    fun size(bytes: Long): String = Formatter.formatShortFileSize(context, bytes)
    val queued = download?.queued.orEmpty()
    @Composable
    fun downloadName(id: String, offered: OfflineRegion? = null): String {
        val saved = installed.firstOrNull { it.id == id }
        val default = OfflineBox.fromId(id)?.let { boxName(it) } ?: (offered ?: saved)?.displayName(language) ?: offlineRegionName(id, language)
        return saved?.localName.orEmpty().ifEmpty { default }
    }

    var viewing by rememberSaveable { mutableStateOf<String?>(null) }
    viewing?.let { tag ->
        val region = installed.firstOrNull { "installed-${it.id}" == tag }
            ?: areas.firstOrNull { "area-${it.region.id}" == tag }?.region
        if (region != null) {
            OfflineCoverage(region, isDark(prefs.theme), language) { viewing = null }
        }
    }

    Column(Modifier.verticalScroll(rememberScrollState()).testTag("offlinePanel")) {
        PanelHeader(stringResource(R.string.offlineMaps), onBack = { vm.back() })
        Text(
            stringResource(R.string.offlineWhat),
            Modifier.padding(horizontal = 16.dp),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        SwitchRow(stringResource(R.string.offlineMode), prefs.offline, hint = stringResource(R.string.offlineModeHint)) { vm.setOfflineMode(it) }

        SwitchRow(
            stringResource(R.string.regionUpdates), prefs.autoUpdateRegions, Modifier.testTag("regionUpdates"),
            hint = stringResource(R.string.regionUpdatesHint), onChange = vm::setRegionUpdates,
        )

        // A download can be tapped far down the list. Show the reason it stopped beside the switch.
        val controls = remember { BringIntoViewRequester() }
        val scope = rememberCoroutineScope()
        fun start(regions: List<OfflineRegion>) {
            // More taps on a blocked queue can leave the same region at its head.
            if (download?.problem == OfflineDownload.Problem.WIFI_REQUIRED) {
                scope.launch { controls.bringIntoView() }
            }
            vm.downloadRegions(regions)
        }
        Column(Modifier.bringIntoViewRequester(controls)) {
            SwitchRow(
                stringResource(R.string.offlineWifiOnly), prefs.regionWifiOnly,
                hint = stringResource(R.string.offlineWifiHint), onChange = vm::setRegionWifiOnly,
            )
            download?.let {
                if (it.problem == OfflineDownload.Problem.WIFI_REQUIRED) {
                    LaunchedEffect(it.region) { controls.bringIntoView() }
                }
                DownloadRow(it, downloadName(it.region.id, it.region), ::size, onCancel = vm::cancelDownload, onRetry = {
                    val box = OfflineBox.fromId(it.region.id)
                    if (box != null) vm.pickOfflineArea(box) else vm.downloadRegion(it.region)
                })
            }
        }

        if (queued.isNotEmpty()) {
            var expanded by rememberSaveable { mutableStateOf(false) }
            Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { expanded = !expanded }, Modifier.testTag("offlineQueue")) {
                    Text(stringResource(R.string.offlineQueue, queued.size))
                    OwmIcon(R.drawable.ic_chevron_down, null, Modifier.rotate(if (expanded) 180f else 0f))
                }
                Spacer(Modifier.weight(1f))
                TextButton(onClick = vm::cancelDownloads) { Text(stringResource(R.string.offlineStopAll)) }
            }
            if (expanded) for (region in queued) key(region.id) {
                RegionRow(downloadName(region.id, region), size(region.bytes), "queued-${region.id}") {
                    TextButton(onClick = { vm.removeQueued(region.id) }, Modifier.testTag("removeQueued-${region.id}")) {
                        Text(stringResource(R.string.offlineCancel))
                    }
                }
            }
        }

        TextButton(onClick = { vm.pickOfflineArea() }, Modifier.padding(horizontal = 8.dp).testTag("pickOfflineArea"), enabled = !ui.offline && prefs.serverUrl.isNotEmpty()) {
            OwmIcon(R.drawable.ic_download, null)
            Text(stringResource(R.string.offlinePickArea), Modifier.padding(start = 8.dp))
        }

        Title(stringResource(R.string.offlineInstalled))
        if (installed.isEmpty()) {
            Text(stringResource(R.string.offlineNoneInstalled), Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        for (region in installed) key(region.id) {
            // the server has a newer build of it (or one with a search index or extra POIs this one lacks)
            val newer = ui.offlineAvailable?.firstOrNull { region.updatedBy(it) }
            // its search index needs a newer app (the map and routes work)
            val stored = if (region.searchNeedsApp(ui.offlineAvailable)) stringResource(R.string.offlineSearchNeedsApp, size(region.bytes)) else size(region.bytes)
            // what "Update" downloads (of the same build only the search index and extra POIs it lacks: not the whole region again)
            val detail = when {
                OfflineBox.fromId(region.id) != null -> stringResource(R.string.offlineBoxStored, stored)
                newer != null -> stringResource(R.string.offlineUpdateSize, stored, size(region.updateBytes(newer)))
                else -> stored
            }
            val defaultName = region.displayName(language)
            val name = region.localName.ifEmpty { defaultName }
            // A custom server can supply out-of-range coordinates that MapLibre would reject.
            val canShow = region.bounds?.let { BBox(-180.0, -90.0, 180.0, 90.0).contains(it) } == true
            RegionRow(
                name, detail, "installed-${region.id}", original = defaultName, onShow = if (canShow) ({ viewing = it }) else null,
                below = {
                    if (newer != null && !download.scheduled(region.id)) {
                        // a button's own minimum width would centre a short word: out of line with the name
                        TextButton(onClick = { start(listOf(newer)) }, Modifier.widthIn(min = 1.dp), contentPadding = PaddingValues(0.dp)) {
                            Text(stringResource(R.string.offlineUpdate))
                        }
                    }
                },
            ) {
                RenameButton(vm, region, defaultName)
                IconButton(onClick = { vm.deleteRegion(region.id) }, Modifier.testTag("delete-${region.id}")) {
                    OwmIcon(R.drawable.ic_trash, stringResource(R.string.offlineDelete, name))
                }
            }
        }

        RouteAreasSection(vm, areas, ::size) { viewing = it }

        val available = ui.offlineAvailable
        // downloads that were stopped or cut off (a new region, or the update of one that is
        // on the phone): what is there of each, to go on from or to throw away. From what is
        // on the phone, so also without the server's list.
        val stopped = begun.filterKeys { it != download?.region?.id && !download.scheduled(it) }
        if (stopped.isNotEmpty() || begunElsewhere.isNotEmpty()) {
            Title(stringResource(R.string.offlineBegunTitle))
            // begun from another server: taking room, not to be continued from this one
            for ((id, bytes) in begunElsewhere) {
                val name = downloadName(id)
                RegionRow(name, stringResource(R.string.offlineBegunElsewhere, size(bytes)), "begunElsewhere-$id") {
                    IconButton(onClick = { vm.discardDownload(id, elsewhere = true) }, Modifier.testTag("discardElsewhere-$id")) {
                        OwmIcon(R.drawable.ic_trash, stringResource(R.string.offlineDiscard, name))
                    }
                }
            }
            for ((id, bytes) in stopped) {
                val offered = available?.firstOrNull { it.id == id }
                val box = OfflineBox.fromId(id)
                val name = downloadName(id, offered)
                val detail = if (offered != null) stringResource(R.string.offlineBegun, size(bytes), size(offered.bytes)) else stringResource(R.string.offlineBegunOnly, size(bytes))
                RegionRow(name, detail, "begun-$id") {
                    IconButton(onClick = { vm.discardDownload(id) }, Modifier.testTag("discard-$id")) {
                        OwmIcon(R.drawable.ic_trash, stringResource(R.string.offlineDiscard, name))
                    }
                    if (box != null || offered != null) {
                        TextButton(
                            onClick = { if (box != null) vm.pickOfflineArea(box) else if (offered != null) start(listOf(offered)) },
                            Modifier.testTag("continue-$id"),
                            enabled = box == null || !ui.offline,
                        ) { Text(stringResource(R.string.offlineContinue)) }
                    }
                }
            }
        }

        if (available != null && ui.offlineLoad != Load.LOADING) {
            val offered = available.associateBy { it.id }
            val saved = installed.associateBy { it.id }
            var heading = false
            for ((code, ids) in offlineCountries) {
                val regions = ids.mapNotNull(offered::get)
                if (regions.size < 2) continue
                val missing = regions.filter { it.id !in saved && !download.scheduled(it.id) }
                if (missing.isEmpty()) continue
                if (!heading) Title(stringResource(R.string.offlineCountries))
                heading = true
                val bytes = missing.sumOf { it.bytes }
                RegionRow(countryName(code.uppercase(), language), stringResource(R.string.offlineCountrySize, missing.size, size(bytes)), "country-$code") {
                    TextButton(onClick = { start(missing) }, Modifier.testTag("downloadCountry-$code")) {
                        Text(stringResource(R.string.offlineDownload))
                    }
                }
            }
        }

        Title(stringResource(R.string.offlineAvailable))
        // the list could not be read again: said so, above the one read before
        if (ui.offlineLoad == Load.ERROR && available != null) {
            StatusRow(stringResource(R.string.offlineListFailed), onRetry = vm::loadOfflineRegions)
        }
        when {
            ui.offlineLoad == Load.LOADING -> StatusRow(stringResource(R.string.loading), loading = true)
            available == null -> StatusRow(stringResource(R.string.offlineListFailed), onRetry = vm::loadOfflineRegions)
            available.isEmpty() -> StatusRow(stringResource(R.string.offlineNoRegions))
            else -> {
                // (what was begun of one has its row above)
                for (region in available.filter { r -> installed.none { it.id == r.id } && r.id !in stopped }) {
                    RegionRow(region.displayName(language), size(region.bytes), "available-${region.id}") {
                        TextButton(
                            onClick = { start(listOf(region)) },
                            Modifier.testTag("download-${region.id}"),
                            enabled = !download.scheduled(region.id),
                        ) {
                            Text(stringResource(if (queued.any { it.id == region.id }) R.string.offlineQueued else R.string.offlineDownload))
                        }
                    }
                }
                Text(
                    stringResource(R.string.offlineInBackground),
                    Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Gap(24.dp)
    }
}

/**
 * The areas around recent routes (`core/offline/RouteAreaStore.kt`): how large, until when they are kept,
 * delete; and the one on its way.
 */
@Composable
private fun RouteAreasSection(vm: AppViewModel, areas: List<RouteArea>, size: (Long) -> String, onShow: (String) -> Unit) {
    val download by vm.routeAreaDownload.collectAsStateWithLifecycle()
    Title(stringResource(R.string.routeAreasTitle))
    Text(
        stringResource(R.string.routeAreasHint),
        Modifier.padding(horizontal = 16.dp),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    download?.let { d ->
        val total = (d.area.mapBytes + d.area.routingBytes).coerceAtLeast(1)
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("routeAreaDownload")) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(R.string.routeArea))
                    Text(
                        if (d.failed) stringResource(R.string.routeAreaFailed) else stringResource(R.string.offlineDownloading, size(d.doneBytes), size(total)),
                        style = MaterialTheme.typography.bodySmall,
                        color = if (d.failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                TextButton(onClick = vm::cancelRouteArea) { Text(stringResource(R.string.offlineCancel)) }
            }
            if (!d.failed) LinearProgressIndicator(progress = { (d.doneBytes.toFloat() / total).coerceIn(0f, 1f) }, Modifier.fillMaxWidth().padding(top = 6.dp))
        }
    }
    val dates = remember { java.text.DateFormat.getDateInstance(java.text.DateFormat.MEDIUM) }
    val defaultName = stringResource(R.string.routeArea)
    for (area in areas) key(area.region.files) {
        val until = dates.format(java.util.Date(area.usedAtMs + AREA_KEEP_MS))
        val name = area.region.localName.ifEmpty { defaultName }
        RegionRow(name, stringResource(R.string.routeAreaKept, size(area.region.bytes), until), "area-${area.region.id}", onShow = onShow) {
            RenameButton(vm, area.region, defaultName)
            IconButton(onClick = { vm.deleteRouteArea(area.region) }, Modifier.testTag("deleteArea-${area.region.id}")) {
                OwmIcon(R.drawable.ic_trash, stringResource(R.string.offlineDelete, name))
            }
        }
    }
}

@Composable
private fun RenameButton(vm: AppViewModel, region: OfflineRegion, defaultName: String) {
    var editing by rememberSaveable { mutableStateOf(false) }
    val title = stringResource(R.string.offlineRename, region.localName.ifEmpty { defaultName })
    IconButton(onClick = { editing = true }, Modifier.testTag("rename-${region.id}")) {
        OwmIcon(R.drawable.ic_edit, title)
    }
    if (!editing) return
    var name by rememberSaveable { mutableStateOf(region.localName) }
    var failed by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val focus = remember { FocusRequester() }
    AlertDialog(
        onDismissRequest = { if (!saving) editing = false },
        title = { Text(title, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            OutlinedTextField(
                value = name,
                onValueChange = { if (it.length <= 80) name = it.replace('\n', ' ').replace('\r', ' ') },
                modifier = Modifier.focusRequester(focus).testTag("offlineName"),
                label = { Text(stringResource(R.string.offlineName)) },
                supportingText = {
                    Text(if (failed) stringResource(R.string.offlineRenameFailed) else stringResource(R.string.offlineNameHint, defaultName))
                },
                isError = failed,
                enabled = !saving,
                singleLine = true,
            )
            LaunchedEffect(Unit) { focus.requestFocus() }
        },
        confirmButton = {
            TextButton(
                enabled = !saving && name.trim() != region.localName,
                onClick = {
                    saving = true
                    scope.launch {
                        if (vm.renameOfflineMap(region, name)) editing = false else failed = true
                        saving = false
                    }
                },
            ) { Text(stringResource(R.string.save)) }
        },
        dismissButton = {
            TextButton(onClick = { editing = false }, enabled = !saving) { Text(stringResource(R.string.cancel)) }
        },
    )
}

@Composable
private fun RegionRow(
    name: String, size: String, tag: String, original: String = name, onShow: ((String) -> Unit)? = null,
    /** For what would leave the name no room beside the other actions. */
    below: @Composable () -> Unit = {},
    actions: @Composable () -> Unit,
) {
    val show = if (onShow == null) Modifier else Modifier.clickable(onClickLabel = stringResource(R.string.showOfflineCoverage)) { onShow(tag) }
    Row(Modifier.fillMaxWidth().testTag(tag).then(show).heightIn(min = 52.dp).padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(name)
            if (original != name) Text(original, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(size, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            below()
        }
        if (onShow != null) OwmIcon(R.drawable.ic_chevron_right, null, Modifier.padding(horizontal = 8.dp), tint = MaterialTheme.colorScheme.primary)
        actions()
    }
}

@Composable
private fun DownloadRow(download: OfflineDownload, name: String, size: (Long) -> String, onCancel: () -> Unit, onRetry: () -> Unit) {
    val total = download.region.bytes.coerceAtLeast(1)
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("offlineDownload")) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(name)
                Text(
                    when (download.problem) {
                        OfflineDownload.Problem.FAILED -> stringResource(R.string.offlineFailed)
                        OfflineDownload.Problem.NO_SPACE -> stringResource(R.string.offlineNoSpace)
                        OfflineDownload.Problem.WIFI_REQUIRED -> stringResource(R.string.offlineWifiRequired)
                        null -> stringResource(R.string.offlineDownloading, size(download.doneBytes), size(download.region.bytes))
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = if (download.problem != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (download.problem == OfflineDownload.Problem.FAILED || download.problem == OfflineDownload.Problem.NO_SPACE) TextButton(onClick = onRetry) { Text(stringResource(R.string.offlineDownload)) }
            TextButton(onClick = onCancel) { Text(stringResource(R.string.offlineCancel)) }
        }
        if (download.problem == null) {
            LinearProgressIndicator(progress = { (download.doneBytes.toFloat() / total).coerceIn(0f, 1f) }, Modifier.fillMaxWidth().padding(top = 6.dp))
        }
    }
}
