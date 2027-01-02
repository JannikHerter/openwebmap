package org.openwebmap.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.FlowRowScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialogDefaults
import androidx.compose.material3.BasicAlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.launch
import org.openwebmap.app.R
import org.openwebmap.app.core.api.ComplaintResult
import org.openwebmap.app.core.api.FUEL_KINDS
import org.openwebmap.app.core.api.FUEL_LABELS
import org.openwebmap.app.core.api.FUEL_MAX_SOURCES
import org.openwebmap.app.core.api.FUEL_PRICE_COMPLAINTS
import org.openwebmap.app.core.api.FUEL_TEXT_COMPLAINTS
import org.openwebmap.app.core.api.FuelMaxPrices
import org.openwebmap.app.core.api.FuelPrices
import org.openwebmap.app.core.api.FuelSource
import org.openwebmap.app.core.api.FuelStation
import org.openwebmap.app.core.api.MTSK_SOURCE
import org.openwebmap.app.core.api.formatFuelPrice
import org.openwebmap.app.core.api.fuelLabel
import org.openwebmap.app.core.api.parsePumpPrice
import org.openwebmap.app.core.api.reportedAt
import org.openwebmap.app.core.geo.countryName
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

/*
 * A gas station's prices (FR, IT, PT; DE: MTS-K, once approved) or the official maximum prices
 * of Belgium and Luxembourg on the place card, the price under a row of the list, and "Report
 * wrong data" (web: fuel/FuelInfo.tsx, FuelComplaintDialog.tsx, CategoryPanel.tsx).
 */

@Composable
private fun priceTime(station: FuelStation, kind: String, locale: Locale, source: FuelSource): String? {
    val date = reportedAt(station, kind, locale) ?: return null
    return if (source.snapshot) stringResource(R.string.fuelSnapshot, date) else date
}

/** `station` and `source`: an open feed's, each price with its time. */
@Composable
private fun PriceRows(prices: FuelPrices, locale: Locale, station: FuelStation? = null, source: FuelSource? = null) {
    for (kind in FUEL_KINDS) {
        val price = prices[kind] ?: continue
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(fuelLabel(kind, station, source))
                if (station != null && source != null) priceTime(station, kind, locale, source)?.let {
                    Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            Text(formatFuelPrice(price, locale, station?.currency ?: "EUR"), fontWeight = FontWeight.SemiBold)
        }
    }
}

@Composable
private fun Header(text: String) {
    Text(text, Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp).semantics { heading() }, style = MaterialTheme.typography.titleSmall)
}

@Composable
private fun Note(
    text: String,
    color: androidx.compose.ui.graphics.Color = MaterialTheme.colorScheme.onSurfaceVariant,
    source: FuelSource? = null,
) {
    // the sources' lines name their licences, linked (LicensedText.kt), an open feed's its page too
    val line = licensed(text)
    val publisher = source?.let { licensed(it.name, it.url) }
    Text(if (publisher == null) line else line + publisher, Modifier.padding(horizontal = 16.dp, vertical = 4.dp), style = MaterialTheme.typography.bodySmall, color = color)
}

/** "2026-12-05" → "5 Dec" / "5. Dez." (web: FuelInfo.tsx `formatDay`). */
internal fun formatDay(day: String, locale: Locale): String =
    runCatching { LocalDate.parse(day).format(DateTimeFormatter.ofPattern(if (locale.language == "de") "d. MMM" else "d MMM", locale)) }.getOrDefault(day)

/**
 * The station's own prices (`source`: their publisher, none for MTS-K), else the country's caps;
 * nothing when neither is known.
 */
@Composable
fun FuelInfo(vm: AppViewModel, station: FuelStation?, source: FuelSource?, max: FuelMaxPrices?, nowMs: Long, locale: Locale, stale: Boolean) {
    var reporting by rememberSaveable { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().testTag("fuelInfo")) {
        if (station != null && station.prices.isNotEmpty()) {
            Header(stringResource(if (stale) R.string.lastKnownPrices else R.string.fuelPrices))
            if (station.source == "example") Note(stringResource(R.string.fuelExample), MaterialTheme.colorScheme.error)
            PriceRows(station.prices, locale, station, source)
            // the station's master data, as § 7 MTSKraftV asks: prices go with their station
            val reported = station.updated?.takeIf { source == null }?.let { formatAgo(it, nowMs) }?.let { stringResource(R.string.chargingReported, it) }
            Note(
                listOfNotNull(
                    stringResource(R.string.fuelReportedFor, listOfNotNull(station.name.ifEmpty { null }, station.address).joinToString(", ")),
                    reported,
                    "${stringResource(R.string.chargingSource)}: ${if (source == null) MTSK_SOURCE else ""}",
                ).joinToString(" · "),
                source = source,
            )
            // (the reports go to MTS-K)
            if (source == null) TextButton(onClick = { reporting = true }, Modifier.padding(horizontal = 4.dp).testTag("fuelReport")) {
                Text(stringResource(R.string.fuelReport))
            }
            if (reporting) FuelReportDialog(vm, station) { reporting = false }
        } else if (max != null) {
            Header(stringResource(R.string.fuelMaxPrices))
            PriceRows(max.prices, locale)
            val note = stringResource(R.string.fuelMaxNote, countryName(max.country, locale), formatDay(max.validFrom, locale))
            Note("$note ${stringResource(R.string.chargingSource)}: ${FUEL_MAX_SOURCES[max.source] ?: max.source}")
        }
    }
}

/**
 * "Super E10 1.729 €" under a row (an open feed's with its time: "Gazole 1.899 € · 18 Dec,
 * 10:08"), or "Super E10 max. price 1.825 €" for a country's cap.
 */
@Composable
fun FuelPriceBadge(badge: FuelBadge, locale: Locale) {
    val label = fuelLabel(badge.kind, badge.station, badge.feed)
    val price = formatFuelPrice(badge.price, locale, badge.station?.currency ?: "EUR")
    val time = if (badge.station != null && badge.feed != null) priceTime(badge.station, badge.kind, locale, badge.feed) else null
    Text(
        if (badge.max) stringResource(R.string.fuelMaxBadge, label, price) else listOfNotNull("$label $price", time).joinToString(" · "),
        Modifier.testTag("fuelPrice"),
        style = MaterialTheme.typography.bodyMedium,
        color = if (badge.max) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
        fontWeight = if (badge.max) FontWeight.Normal else FontWeight.SemiBold,
    )
}

/** Under a list with prices: who publishes them (MTS-K, Statbel, STATEC). */
@Composable
fun FuelListSource(sources: List<String>) {
    Note("${stringResource(R.string.fuelPrices)} · ${stringResource(R.string.chargingSource)}: ${sources.joinToString(", ")}")
}

/**
 * "Report wrong data" at a station with MTS-K prices: the complaints office § 7 MTSKraftV asks
 * of us. Saved by the places service for MTS-K's weekly upload; nothing about the sender.
 */
@Composable
private fun FuelReportDialog(vm: AppViewModel, station: FuelStation, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    var type by rememberSaveable { mutableStateOf("wrongPriceE10") }
    var value by rememberSaveable { mutableStateOf("") }
    var choosing by remember { mutableStateOf(false) }
    var sending by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<ComplaintResult?>(null) }
    val failed = remember { BringIntoViewRequester() }
    val textLabels = mapOf(
        "wrongPetrolStationName" to R.string.fuelReportName,
        "wrongPetrolStationBrand" to R.string.fuelReportBrand,
        "wrongPetrolStationStreet" to R.string.fuelReportStreet,
        "wrongPetrolStationHouseNumber" to R.string.fuelReportHouseNumber,
        "wrongPetrolStationPostcode" to R.string.fuelReportPostcode,
        "wrongPetrolStationPlace" to R.string.fuelReportPlace,
    )
    val options = FUEL_PRICE_COMPLAINTS.map { (kind, id) -> id to stringResource(R.string.fuelReportPrice, FUEL_LABELS[kind] ?: kind) } +
        FUEL_TEXT_COMPLAINTS.map { id -> id to stringResource(textLabels.getValue(id)) }
    val isPrice = type.startsWith("wrongPrice")
    val price = if (isPrice) parsePumpPrice(value) else null
    val text = value.replace(Regex("\\s+"), " ").trim()
    val ready = if (isPrice) price != null else text.isNotEmpty()
    val send: () -> Unit = {
        sending = true
        scope.launch {
            result = vm.reportFuel(station.id, type, price, if (isPrice) null else text)
            sending = false
        }
    }
    ReportDialogLayout(
        title = stringResource(R.string.fuelReport),
        onDismissRequest = onClose,
        modifier = Modifier.testTag("fuelReportDialog"),
        buttons = {
            if (result == ComplaintResult.SENT) {
                Button(onClick = onClose) { Text(stringResource(R.string.close)) }
            } else {
                TextButton(onClick = onClose) { Text(stringResource(R.string.cancel)) }
                Button(onClick = send, enabled = !sending && ready, modifier = Modifier.testTag("fuelReportSend")) {
                    Text(stringResource(if (sending) R.string.reportSending else R.string.fuelReportSend))
                }
            }
        },
    ) {
        Text(listOfNotNull(station.name, station.address).joinToString(", "), color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (result == ComplaintResult.SENT) {
            Text(stringResource(R.string.fuelReportSent), Modifier.padding(top = 8.dp).testTag("fuelReportSent"))
        } else {
            Text(stringResource(R.string.fuelReportWhat), Modifier.padding(top = 8.dp), style = MaterialTheme.typography.labelLarge)
            Box {
                OutlinedButton(onClick = { choosing = true }, Modifier.fillMaxWidth().testTag("fuelReportType")) {
                    Text(options.first { it.first == type }.second)
                }
                DropdownMenu(expanded = choosing, onDismissRequest = { choosing = false }) {
                    for ((id, label) in options) DropdownMenuItem(
                        text = { Text(label) },
                        onClick = {
                            type = id
                            value = ""
                            choosing = false
                            result = null
                        },
                    )
                }
            }
            OutlinedTextField(
                value = value,
                onValueChange = {
                    value = it.take(120)
                    result = null
                },
                label = { Text(stringResource(if (isPrice) R.string.fuelReportPriceSeen else R.string.fuelReportCorrect)) },
                singleLine = true,
                // Send from the keyboard too: on a short screen the button may be scrolled away.
                keyboardOptions = KeyboardOptions(
                    keyboardType = if (isPrice) KeyboardType.Decimal else KeyboardType.Text,
                    imeAction = ImeAction.Send,
                ),
                keyboardActions = KeyboardActions(onSend = { if (ready && !sending) send() }),
                modifier = Modifier.fillMaxWidth().padding(top = 8.dp).testTag("fuelReportValue"),
            )
            Text(stringResource(R.string.fuelReportHint), Modifier.padding(top = 6.dp), style = MaterialTheme.typography.bodySmall)
            result?.let { r ->
                Text(
                    stringResource(if (r == ComplaintResult.TOO_MANY) R.string.fuelReportTooMany else R.string.fuelReportFailed),
                    Modifier.padding(top = 4.dp).bringIntoViewRequester(failed),
                    color = MaterialTheme.colorScheme.error,
                )
                // after a send from the keyboard it can be below the fold
                LaunchedEffect(r) { failed.bringIntoView() }
            }
        }
    }
}

/**
 * AlertDialog's layout, except on a short screen. Compose text fields keep a landscape phone's
 * keyboard out of fullscreen, so about 200 dp are left above it: with AlertDialog's fixed title
 * and buttons the body's viewport was 32 dp, half a text field. There the title and buttons
 * scroll with the body.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ReportDialogLayout(
    title: String,
    onDismissRequest: () -> Unit,
    modifier: Modifier,
    buttons: @Composable FlowRowScope.() -> Unit,
    body: @Composable ColumnScope.(short: Boolean) -> Unit,
) {
    BasicAlertDialog(
        onDismissRequest = onDismissRequest,
        // Let Compose handle the keyboard insets so the body keeps the focused field in view.
        properties = DialogProperties(decorFitsSystemWindows = false),
        modifier = Modifier.safeDrawingPadding().then(modifier),
    ) {
        Surface(
            shape = AlertDialogDefaults.shape,
            color = AlertDialogDefaults.containerColor,
            tonalElevation = AlertDialogDefaults.TonalElevation,
        ) {
            BoxWithConstraints(Modifier.padding(24.dp)) {
                // The title and buttons take 112 dp: when that would leave the body less than
                // 80 dp (a 64 dp text field and a little), they scroll with it.
                val short = maxHeight < 192.dp
                val heading = @Composable {
                    Text(
                        title,
                        Modifier.padding(bottom = 16.dp),
                        color = AlertDialogDefaults.titleContentColor,
                        style = MaterialTheme.typography.headlineSmall,
                    )
                }
                val actions = @Composable {
                    FlowRow(
                        Modifier.fillMaxWidth().padding(top = 24.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                        content = buttons,
                    )
                }
                Column {
                    if (!short) heading()
                    // the same node in both layouts, so the focused field keeps its focus
                    Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                        if (short) heading()
                        CompositionLocalProvider(
                            LocalContentColor provides AlertDialogDefaults.textContentColor,
                            LocalTextStyle provides MaterialTheme.typography.bodyMedium,
                        ) { body(short) }
                        if (short) actions()
                    }
                    if (!short) actions()
                }
            }
        }
    }
}
