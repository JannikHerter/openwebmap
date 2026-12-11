package org.openwebmap.app.ui

import android.text.format.DateFormat
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import org.openwebmap.app.R
import org.openwebmap.app.core.api.ChargeLocation
import org.openwebmap.app.core.api.ChargePrice
import org.openwebmap.app.core.api.PARKING_SOURCES
import org.openwebmap.app.core.api.ParkingSite
import org.openwebmap.app.core.api.ParkingTypical
import org.openwebmap.app.core.api.Usual
import org.openwebmap.app.core.api.formatChargePrice
import org.openwebmap.app.core.api.freeLabel
import org.openwebmap.app.core.api.hourRange
import org.openwebmap.app.core.api.nowVsUsual
import org.openwebmap.app.core.api.weekHour
import java.text.NumberFormat
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import org.openwebmap.app.core.text.Ago
import org.openwebmap.app.core.text.agoOf

/*
 * A charging station's live state and a car park's free spaces on the place card (web:
 * charging/ChargingInfo.tsx, parking/ParkingInfo.tsx), and the counts in the category list.
 */

/** How often the card asks again: a minute for chargers, two for car parks (as the web app). */
const val CHARGING_REFRESH_MS = 60_000L
const val PARKING_REFRESH_MS = 120_000L

/**
 * The list's charging counts outlast failed polls this long after the last answer (web:
 * `CHARGING_LIST_MAX_AGE_MS`): one network error doesn't blank them for two minutes.
 */
const val CHARGING_LIST_MAX_AGE_MS = 15 * 60_000L

internal val CHARGING_SOURCES = mapOf(
    "ndw" to "NDW (DOT-NL)",
    "chargy" to "Chargy",
    "ocpdb" to "MobiData BW (OCPDB)",
    "bnetza" to "Bundesnetzagentur (CC BY 4.0)",
    "bfe" to "Bundesamt für Energie BFE, \"Ladestationen für Elektroautos\" (Opendata BY ASK)",
)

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

/** "Source: …" for the lists and the EV planner, each publisher once (web: ChargingInfo.tsx `chargingSourcesLine`). */
@Composable
fun chargingSourcesLine(sources: List<String>): String =
    "${stringResource(R.string.chargingSource)}: ${sources.distinct().joinToString("; ") { CHARGING_SOURCES[it] ?: it }}"

/** Under the list: the live counts' publishers, as the prices name theirs (web: CategoryPanel.tsx). */
@Composable
fun ChargingListSource(sources: List<String>) =
    SmallNote("${stringResource(R.string.chargingLive)} · ${chargingSourcesLine(sources)}")

@Composable
private fun SmallNote(text: String) {
    Text(
        licensed(text),
        Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

/** The charging points with their plugs, power, ad-hoc prices and (NL, LU, DE) how many are free right now. */
@Composable
fun ChargingInfo(loc: ChargeLocation, fetched: String?, nowMs: Long) {
    // the German register has plugs and power, no live state
    val live = loc.connectors.any { it.available != null }
    // ad-hoc prices (AFIR): one line when all plugs cost the same, else per plug
    val locale = LocalConfiguration.current.locales[0]
    val perSessionText = stringResource(R.string.chargingPerSession, "%s")
    val price = { p: ChargePrice -> formatChargePrice(p, locale) { perSessionText.replace("%s", it) } }
    val prices = loc.connectors.mapNotNull { it.price?.let(price) }.distinct()
    // also per plug when some plugs have none: one line would read as the price of all
    val perPlug = prices.size > 1 || (prices.isNotEmpty() && loc.connectors.any { it.price == null })
    Column(Modifier.fillMaxWidth().testTag("chargingInfo")) {
        LiveHeader(stringResource(if (live) R.string.chargingLive else R.string.chargingPoints))
        for (c in loc.connectors) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                val power = c.powerKw.let { if (it % 1.0 == 0.0) it.toLong().toString() else it.toString() }
                val plugPrice = if (perPlug) c.price?.let { " · ${price(it)}" } ?: "" else ""
                // 0 kW: the feed has no power for it (many Swiss charge points)
                val kw = if (c.powerKw > 0) " · $power kW" else ""
                Text("${plugName(c.plug)}$kw${if (c.dc) " DC" else ""}$plugPrice", Modifier.weight(1f))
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
        if (prices.isNotEmpty()) {
            val adHoc = stringResource(R.string.chargingAdHoc)
            Text(
                if (perPlug) adHoc else "$adHoc: ${prices[0]}",
                Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        val reported = loc.updated?.let { formatAgo(it, nowMs) }?.let { stringResource(R.string.chargingReported, it) }
        val checked = fetched?.let { formatAgo(it, nowMs) }?.let { stringResource(R.string.chargingChecked, it) }
        val source = "${stringResource(R.string.chargingSource)}: ${loc.publisher?.let { "$it, " } ?: ""}${CHARGING_SOURCES[loc.source] ?: loc.source}"
        SmallNote(listOfNotNull(loc.operator, reported, source, checked).joinToString(" · "))
    }
}

/** Free spaces right now at a car park with live counts, and how full it usually is. */
@Composable
fun ParkingInfo(site: ParkingSite, nowMs: Long, typical: ParkingTypical? = null) {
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
        typical?.let { UsualOccupancy(site, it, nowMs) }
    }
}

/**
 * "Usually X % full" per hour, like popular times, but learnt from the operator's own live
 * counts (no visitor data), with the live count against the usual for this hour (web:
 * parking/UsualOccupancy.tsx).
 */
@Composable
private fun UsualOccupancy(site: ParkingSite, typical: ParkingTypical, nowMs: Long) {
    val range = hourRange(typical) ?: return
    val locale = LocalConfiguration.current.locales[0]
    val today = weekHour(nowMs)
    var day by rememberSaveable(typical.id) { mutableIntStateOf(today.day) }
    var picking by remember { mutableStateOf(false) }
    val dayNames = remember(locale) { DayOfWeek.entries.map { it.getDisplayName(TextStyle.FULL_STANDALONE, locale).replaceFirstChar { c -> c.titlecase(locale) } } }
    val hourName = remember(locale) { DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, "j"), locale) }
    fun hour(h: Int) = hourName.format(LocalTime.of(h, 0))
    val pct = remember(locale) { NumberFormat.getPercentInstance(locale) }
    fun percent(v: Int) = pct.format(v / 100.0)
    val dark = MaterialTheme.colorScheme.surface.luminance() < 0.5f
    val series = if (dark) SERIES_DARK else SERIES_LIGHT
    val main = series[0]
    val usualColor = main.copy(alpha = 0.5f)
    val liveColor = series[1]
    val compare = nowVsUsual(site, typical, nowMs)?.takeIf { day == today.day }
    val values = typical.week.getOrNull(day).orEmpty()
    val known = range.filter { values.getOrNull(it) != null }

    Column(Modifier.fillMaxWidth().padding(top = 8.dp).testTag("usualOccupancy")) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.parkingUsual), Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleSmall)
            val dayLabel = "${stringResource(R.string.parkingUsualDay)}: ${dayNames[day]}"
            Box {
                TextButton(onClick = { picking = true }, modifier = Modifier.semantics { contentDescription = dayLabel }) { Text(dayNames[day]) }
                DropdownMenu(picking, { picking = false }) {
                    dayNames.forEachIndexed { d, name -> DropdownMenuItem(text = { Text(name) }, onClick = { day = d; picking = false }) }
                }
            }
        }
        compare?.let { c ->
            val verdict = stringResource(
                when (c.verdict) {
                    Usual.FULLER -> R.string.parkingFullerThanUsual
                    Usual.EMPTIER -> R.string.parkingEmptierThanUsual
                    Usual.USUAL -> R.string.parkingAsUsual
                },
            )
            Text(
                "$verdict · ${stringResource(R.string.parkingNowUsual, percent(c.now), percent(c.usual))}",
                Modifier.padding(horizontal = 16.dp, vertical = 2.dp),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
            )
        }
        if (known.isEmpty()) {
            SmallNote(stringResource(R.string.parkingUsualNoData))
        } else {
            val peak = known.maxBy { values[it] ?: 0 }
            val summary = stringResource(R.string.parkingUsualPeak, dayNames[day], hour(peak), percent(values[peak] ?: 0))
            Row(
                Modifier.fillMaxWidth().height(64.dp).padding(horizontal = 16.dp).clearAndSetSemantics { contentDescription = summary },
                horizontalArrangement = Arrangement.spacedBy(2.dp),
                verticalAlignment = Alignment.Bottom,
            ) {
                for (h in range) {
                    val v = values.getOrNull(h)
                    val current = day == today.day && h == today.hour
                    Box(Modifier.weight(1f).fillMaxHeight(), contentAlignment = Alignment.BottomCenter) {
                        if (v != null) {
                            Box(Modifier.fillMaxWidth().fillMaxHeight(maxOf(v, 2) / 100f).clip(RoundedCornerShape(topStart = 4.dp, topEnd = 4.dp)).background(if (current) main else usualColor))
                        }
                        if (current && compare != null) {
                            Box(Modifier.fillMaxWidth(0.5f).fillMaxHeight(maxOf(compare.now, 2) / 100f).clip(RoundedCornerShape(topStart = 4.dp, topEnd = 4.dp)).background(liveColor))
                        }
                    }
                }
            }
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp).semantics { hideFromAccessibility() }, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                for (h in range) {
                    Box(Modifier.weight(1f)) {
                        // wider than its bar: runs on over the next ones (web: overflow visible)
                        if (h % 6 == 0) {
                            Text(
                                hour(h),
                                Modifier.wrapContentWidth(Alignment.Start, unbounded = true),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                softWrap = false,
                            )
                        }
                    }
                }
            }
            if (compare != null) {
                Row(Modifier.padding(horizontal = 16.dp, vertical = 2.dp).clearAndSetSemantics {}, verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(10.dp).clip(RoundedCornerShape(3.dp)).background(usualColor))
                    Text(" ${stringResource(R.string.parkingUsualLegend)}   ", style = MaterialTheme.typography.labelSmall)
                    Box(Modifier.size(10.dp).clip(RoundedCornerShape(3.dp)).background(liveColor))
                    Text(" ${stringResource(R.string.parkingNowLegend)}", style = MaterialTheme.typography.labelSmall)
                }
            }
        }
        val since = runCatching { LocalDate.parse(typical.since).format(DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, "dMMM"), locale)) }.getOrDefault(typical.since)
        SmallNote(stringResource(R.string.parkingUsualSource, since))
    }
}
