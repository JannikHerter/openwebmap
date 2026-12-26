package org.openwebmap.app.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.graphics.toColorInt
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import org.openwebmap.app.R
import org.openwebmap.app.core.api.SharingMap
import org.openwebmap.app.core.api.SharingPoint
import org.openwebmap.app.core.api.SharingProvider
import org.openwebmap.app.core.api.sharingStation
import org.openwebmap.app.core.api.sharingView
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.model.LayerState
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.map.MapController
import org.openwebmap.app.map.SHARING_COLORS
import java.time.Instant

// Web: sharing/Sharing.tsx. Only a visible view holds a reading. The service leaves 90 seconds
// of the 15 minutes for transport and display. Clear even on a failed or hung refresh.
private data class Snapshot(val data: SharingMap? = null, val failed: Boolean = false)

@Composable
private fun reading(vm: AppViewModel, server: String, query: List<Pair<String, String>>?, retry: Int = 0): Snapshot {
    val owner = LocalLifecycleOwner.current
    var snapshot by remember(server, query, retry) { mutableStateOf(Snapshot()) }
    LaunchedEffect(owner, server, query, retry) {
        if (query == null) return@LaunchedEffect
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            try {
                if ("provider" in query.toMap()) delay(700) // wait for the camera to settle
                while (true) {
                    snapshot = Snapshot()
                    val data = try {
                        withTimeoutOrNull(15_000) { vm.sharing(query) }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        null
                    }
                    snapshot = Snapshot(data, failed = data == null)
                    delay(60_000)
                }
            } finally {
                snapshot = Snapshot()
            }
        }
    }
    return snapshot
}

@Composable
private fun Publisher(provider: SharingProvider) {
    val c = provider.credit
    Text(licensed("${c.name} (${c.licence})", c.url), style = MaterialTheme.typography.labelSmall)
}

@Composable
private fun Reading(p: SharingPoint, provider: SharingProvider, now: Long) {
    val (vehicle, count) = when (p.kind) {
        "bike" -> R.string.bike to R.string.sharingBikes
        "car" -> R.string.car to R.string.sharingCars
        "scooter" -> R.string.sharingScooter to R.string.sharingScooters
        else -> R.string.sharingVehicle to R.string.sharingVehicles
    }
    Column(Modifier.testTag("sharingReading")) {
        Text(p.station ?: stringResource(vehicle), style = MaterialTheme.typography.titleSmall)
        Text(listOfNotNull(provider.name, provider.operator).distinct().joinToString(" · "))
        if (p.station != null) {
            val unknown = stringResource(R.string.sharingUnknown)
            Text("${stringResource(count)} ${p.available ?: unknown} · ${stringResource(R.string.sharingDocks)} ${p.docks ?: unknown}")
        }
        p.at?.let { formatAgo(Instant.ofEpochMilli(it).toString(), now) }?.let {
            Text(stringResource(R.string.chargingReported, it), style = MaterialTheme.typography.bodySmall)
        }
        Publisher(provider)
    }
}

@Composable
internal fun SharingStation(vm: AppViewModel, server: String, place: Place) {
    val query = sharingStation(place) ?: return
    val data = reading(vm, server, query).data ?: return
    val point = data.points.singleOrNull() ?: return
    val provider = data.providers.find { it.id == point.provider } ?: return
    Box(Modifier.padding(16.dp)) { Reading(point, provider, vm.now()) }
}

/** Web: sharing/SharingLayer.tsx. A tap only keeps an index into the current answer. */
@Composable
internal fun sharingLayer(
    vm: AppViewModel,
    controller: MapController?,
    server: String,
    view: BBox?,
    zoom: Double,
    tapped: Int?,
    dismiss: () -> Unit,
): LegendCard {
    var provider by remember { mutableStateOf("") }
    var retry by remember { mutableIntStateOf(0) }
    val center = remember(controller, view) { controller?.center }
    val query = center?.let { sharingView(it, zoom, provider) }
    val snapshot = reading(vm, server, query, retry)
    val data = snapshot.data
    DisposableEffect(controller) { onDispose { controller?.setSharing(null) } }
    LaunchedEffect(controller, data) {
        controller?.setSharing(data)
        if (data == null) dismiss()
        else if (provider.isNotEmpty() && data.providers.none { it.id == provider }) provider = ""
    }
    val point = tapped?.let { data?.points?.getOrNull(it) }
    val source = data?.providers?.find { it.id == point?.provider }
    if (point != null && source != null) {
        AlertDialog(
            onDismissRequest = dismiss,
            text = { Reading(point, source, vm.now()) },
            confirmButton = { TextButton(dismiss) { Text(stringResource(R.string.close)) } },
        )
    }
    val state = when {
        query == null -> LayerState.Zoom
        snapshot.failed -> LayerState.Failed
        data == null -> LayerState.Loading
        data.providers.isEmpty() -> LayerState.NotHere
        else -> null
    }
    return LegendCard("sharing", R.drawable.ic_bike, R.string.layerSharing, state, { retry++ }) {
        if (data != null) SharingKey(data, provider) { provider = it }
    }
}

@Composable
private fun SharingKey(data: SharingMap, provider: String, choose: (String) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    val selected = data.providers.find { it.id == provider }
    val all = stringResource(R.string.sharingAll)
    val colors = SHARING_COLORS.map { Color(it.toColorInt()) }
    Column {
        LegendSteps(stringResource(R.string.layerSharing), colors.take(2), listOf(stringResource(R.string.sharingStation), stringResource(R.string.sharingFree)))
        Box {
            TextButton({ expanded = true }) { Text(selected?.name ?: all) }
            DropdownMenu(expanded, { expanded = false }) {
                DropdownMenuItem({ Text(all) }, { choose(""); expanded = false })
                for (p in data.providers) DropdownMenuItem({ Text(p.name) }, { choose(p.id); expanded = false })
            }
        }
        if (selected != null) {
            val rules = stringResource(R.string.sharingRules)
            if (data.zones.isEmpty()) Text("$rules · ${stringResource(R.string.sharingUnknown)}", style = MaterialTheme.typography.bodySmall)
            else {
                LegendSteps(rules, colors.drop(2), listOf(R.string.sharingNoRide, R.string.sharingNoPark, R.string.sharingBoth).map { stringResource(it) })
                Text(stringResource(R.string.sharingCaution), style = MaterialTheme.typography.labelSmall)
            }
        }
        for (p in (selected?.let { listOf(it) } ?: data.providers).distinctBy { it.credit }) Publisher(p)
    }
}
