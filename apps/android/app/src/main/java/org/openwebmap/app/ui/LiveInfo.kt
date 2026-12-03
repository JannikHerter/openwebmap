package org.openwebmap.app.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import org.openwebmap.app.R
import org.openwebmap.app.core.api.ChargeLocation
import org.openwebmap.app.core.api.PARKING_SOURCES
import org.openwebmap.app.core.api.ParkingSite
import org.openwebmap.app.core.api.freeLabel
import org.openwebmap.app.core.text.Ago
import org.openwebmap.app.core.text.agoOf

/*
 * A charging station's live state and a car park's free spaces on the place card (web:
 * charging/ChargingInfo.tsx, parking/ParkingInfo.tsx), and the counts in the category list.
 */

/** How often the card asks again: a minute for chargers, two for car parks (as the web app). */
const val CHARGING_REFRESH_MS = 60_000L
const val PARKING_REFRESH_MS = 120_000L

private val CHARGING_SOURCES = mapOf("ndw" to "NDW (DOT-NL)", "chargy" to "Chargy", "bnetza" to "Bundesnetzagentur (CC BY 4.0)")

@Composable
private fun plugName(plug: String) = stringResource(
    when (plug) {
        "type2" -> R.string.plugType2
        "ccs" -> R.string.plugCcs
        "chademo" -> R.string.plugChademo
        "type1" -> R.string.plugType1
        else -> R.string.plugOther
    },
)

/** "5 min ago" (web: `formatAgo`); null for a time that can't be read. */
@Composable
fun formatAgo(iso: String, nowMs: Long): String? = when (val ago = agoOf(iso, nowMs)) {
    null -> null
    Ago.JustNow -> stringResource(R.string.justNow)
    is Ago.Minutes -> stringResource(R.string.minutesAgo, ago.n.toString())
    is Ago.Hours -> stringResource(R.string.hoursAgo, ago.n.toString())
    Ago.Yesterday -> stringResource(R.string.dayAgo)
    is Ago.Days -> stringResource(R.string.daysAgo, ago.n.toString())
}

@Composable
private fun freeColor(free: Boolean) = if (free) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error

/** "2 of 4 free" / "all 4 in use" for a charging station, "12 spaces free" / "Full" for a car park. */
@Composable
fun liveCountText(count: LiveCount): String = when {
    count.parking && count.free > 0 -> if (count.free == 1) stringResource(R.string.parkingFreeOne) else stringResource(R.string.parkingFree, count.free.toString())
    count.parking -> stringResource(R.string.parkingFull)
    count.free > 0 -> stringResource(R.string.chargingFree, count.free.toString(), (count.total ?: 0).toString())
    else -> stringResource(R.string.chargingBusy, (count.total ?: 0).toString())
}

/** The count under a row of the list, green while there is room. */
@Composable
fun LiveBadge(count: LiveCount) {
    Text(
        liveCountText(count),
        Modifier.testTag("liveCount"),
        style = MaterialTheme.typography.bodyMedium,
        color = freeColor(count.free > 0),
        fontWeight = FontWeight.SemiBold,
    )
}

@Composable
private fun LiveHeader(text: String) {
    Row(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp).semantics { heading() }, verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = MaterialTheme.typography.titleSmall)
    }
}

@Composable
private fun SmallNote(text: String) {
    Text(
        text,
        Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

/** The charging points with their plugs, power and (NL, LU) how many are free right now. */
@Composable
fun ChargingInfo(loc: ChargeLocation, fetched: String?, nowMs: Long) {
    // the German register has plugs and power, no live state
    val live = loc.connectors.any { it.available != null }
    Column(Modifier.fillMaxWidth().testTag("chargingInfo")) {
        LiveHeader(stringResource(if (live) R.string.chargingLive else R.string.chargingPoints))
        for (c in loc.connectors) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                val power = c.powerKw.let { if (it % 1.0 == 0.0) it.toLong().toString() else it.toString() }
                Text("${plugName(c.plug)} · $power kW${if (c.dc) " DC" else ""}", Modifier.weight(1f))
                val available = c.available
                if (available == null) {
                    Text("${c.total} ×", color = MaterialTheme.colorScheme.onSurfaceVariant)
                } else {
                    Text(
                        if (available > 0) stringResource(R.string.chargingFree, available.toString(), c.total.toString())
                        else stringResource(R.string.chargingBusy, c.total.toString()),
                        color = freeColor(available > 0),
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }
        val reported = loc.updated?.let { formatAgo(it, nowMs) }?.let { stringResource(R.string.chargingReported, it) }
        val checked = fetched?.let { formatAgo(it, nowMs) }?.let { stringResource(R.string.chargingChecked, it) }
        val source = "${stringResource(R.string.chargingSource)}: ${CHARGING_SOURCES[loc.source] ?: loc.source}"
        SmallNote(listOfNotNull(loc.operator, reported, source, checked).joinToString(" · "))
    }
}

/** Free spaces right now at a car park with live counts. */
@Composable
fun ParkingInfo(site: ParkingSite, nowMs: Long) {
    val label = freeLabel(site) ?: return
    val context = LocalContext.current
    Column(Modifier.fillMaxWidth().testTag("parkingInfo")) {
        LiveHeader(stringResource(R.string.parkingLive))
        val total = label.total
        val count = when {
            label.free <= 0 -> stringResource(R.string.parkingFull)
            total != null && label.free == 1 -> stringResource(R.string.parkingFreeOneOf, total.toString())
            total != null -> stringResource(R.string.parkingFreeOf, label.free.toString(), total.toString())
            label.free == 1 -> stringResource(R.string.parkingFreeOne)
            else -> stringResource(R.string.parkingFree, label.free.toString())
        }
        Text(
            if (site.open == false) "$count · ${stringResource(R.string.closedNow)}" else count,
            Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            color = freeColor(label.free > 0),
            fontWeight = FontWeight.SemiBold,
        )
        val reported = site.updated?.let { formatAgo(it, nowMs) }?.let { stringResource(R.string.chargingReported, it) }
        // the publisher the licence asks to name, then the platform it came through
        val source = "${stringResource(R.string.chargingSource)}: ${site.publisher?.let { "$it, " } ?: ""}${PARKING_SOURCES[site.source] ?: site.source}"
        SmallNote(listOfNotNull(reported, source).joinToString(" · "))
        site.url?.takeIf { it.startsWith("https://") }?.let { url ->
            androidx.compose.material3.TextButton(
                onClick = { runCatching { context.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, url.toUri())) } },
                modifier = Modifier.padding(horizontal = 4.dp),
            ) { Text(stringResource(R.string.operatorPage)) }
        }
    }
}
