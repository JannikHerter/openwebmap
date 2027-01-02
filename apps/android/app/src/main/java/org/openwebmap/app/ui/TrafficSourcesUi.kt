package org.openwebmap.app.ui

import android.content.Intent
import androidx.core.net.toUri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import org.openwebmap.app.R
import org.openwebmap.app.core.api.SOURCES_REFRESH_MS
import org.openwebmap.app.core.api.SourceStatus
import org.openwebmap.app.data.Prefs
import java.text.NumberFormat
import java.util.Locale

/** The flow colours of the map, mildest first (web: TrafficLayer.tsx `FLOW_COLORS`). */
private val FLOW_LEGEND = listOf(0xFF16A34A, 0xFFEAB308, 0xFFF97316, 0xFFDC2626, 0xFF7F1D1D)

/** Source names in the UI language (the service names them in the publisher's). */
@Composable
private fun sourceTitle(s: SourceStatus): String = when (s.id) {
    "autobahn" -> stringResource(R.string.srcAutobahn)
    "ndw-speed" -> stringResource(R.string.srcNdwSpeed)
    "ndw-traveltime" -> stringResource(R.string.srcNdwTravelTime)
    "ndw-closures" -> stringResource(R.string.srcNdwClosures)
    "ndw-bridges" -> stringResource(R.string.srcNdwBridges)
    "cita" -> stringResource(R.string.srcCita)
    "gipod" -> stringResource(R.string.srcGipod)
    else -> s.name
}

/** Licence names stay as published (CC0 1.0, Modellicentie …); descriptions are translated. */
@Composable
private fun sourceLicense(s: SourceStatus): String = when {
    s.id == "autobahn" -> stringResource(R.string.licAutobahn)
    s.id.startsWith("ndw-") -> stringResource(R.string.licNdw)
    else -> s.license
}

/** Where the traffic data comes from and how fresh it is, "transparent traffic" (web: traffic/TrafficPanel.tsx). */
@Composable
fun TrafficPanel(vm: AppViewModel, ui: UiState, prefs: Prefs) {
    val context = LocalContext.current
    val count = NumberFormat.getIntegerInstance(Locale.forLanguageTag(vm.strings.locale))
    LaunchedEffect(prefs.serverUrl) {
        while (true) {
            vm.refreshTrafficSources()
            delay(SOURCES_REFRESH_MS)
        }
    }
    Column(Modifier.testTag("trafficPanel")) {
        PanelHeader(stringResource(R.string.traffic), onBack = { vm.back() })
        LazyColumn {
            item {
                SwitchRow(stringResource(R.string.layerTraffic), prefs.showTraffic) { vm.setShowTraffic(it) }
                Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                    for (color in FLOW_LEGEND) Box(Modifier.size(width = 36.dp, height = 6.dp).background(Color(color), RoundedCornerShape(3.dp)))
                }
                Text(
                    stringResource(R.string.trafficSources),
                    Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp),
                    style = MaterialTheme.typography.titleMedium,
                )
                Text(
                    stringResource(R.string.trafficSourcesIntro),
                    Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
                if (ui.trafficSourcesFailed) {
                    Text(stringResource(R.string.trafficUnavailable), Modifier.padding(16.dp).testTag("sourcesError"), color = MaterialTheme.colorScheme.error)
                }
                val live = ui.trafficSources?.liveTraffic
                if (live?.enabled == true) {
                    Text(
                        stringResource(R.string.liveRouting, count.format(live.edgesWithTraffic), count.format(live.closedEdges)),
                        Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("liveRouting"),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
                if (ui.trafficSources == null && !ui.trafficSourcesFailed) StatusRow(stringResource(R.string.loading), loading = true)
            }
            items(ui.trafficSources?.sources.orEmpty(), key = { it.id }) { s ->
                HorizontalDivider(Modifier.padding(top = 8.dp))
                Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("source-${s.id}")) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(sourceTitle(s), Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
                        Surface(shape = LabelShape, color = MaterialTheme.colorScheme.secondaryContainer) {
                            Text(s.country, Modifier.padding(horizontal = 6.dp, vertical = 2.dp), style = MaterialTheme.typography.labelSmall)
                        }
                    }
                    val updated = s.lastSuccessAt?.let { formatAgo(it, vm.now()) }?.let { stringResource(R.string.lastUpdate, it) }
                        ?: stringResource(R.string.notUpdated)
                    val parts = listOfNotNull(
                        updated,
                        stringResource(R.string.items, count.format(s.itemCount)),
                        s.matchedCount.takeIf { it > 0 }?.let { stringResource(R.string.matched, count.format(it)) },
                    )
                    Text(parts.joinToString(" · "), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                    s.lastError?.let { error ->
                        var open by rememberSaveable { mutableStateOf(false) }
                        TextButton(
                            onClick = { open = !open },
                            modifier = Modifier.semantics {
                                if (open) collapse { open = false; true } else expand { open = true; true }
                            },
                        ) {
                            Text(stringResource(R.string.sourceUpdateFailed), color = MaterialTheme.colorScheme.error)
                            OwmIcon(if (open) R.drawable.ic_arrow_up else R.drawable.ic_chevron_down, null, Modifier.padding(start = 4.dp), size = 18.dp)
                        }
                        if (open) {
                            Text(stringResource(R.string.sourceError, error), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    Row {
                        val homepage = s.homepage
                        Text(
                            s.publisher,
                            if (homepage.isEmpty()) Modifier
                            else Modifier.clickable(role = Role.Button) {
                                runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, homepage.toUri())) }
                            },
                            color = if (homepage.isEmpty()) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.primary,
                            textDecoration = if (homepage.isEmpty()) null else TextDecoration.Underline,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                    Text(licensed(sourceLicense(s)), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                }
            }
            item { Gap(16.dp) }
        }
    }
}
