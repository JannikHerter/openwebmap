package org.openwebmap.app.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.api.CURRENCIES
import org.openwebmap.app.core.api.FUEL_MAX_SOURCES
import org.openwebmap.app.core.api.MAX_PEOPLE
import org.openwebmap.app.core.api.MAX_PRICE
import org.openwebmap.app.core.api.OpenPrice
import org.openwebmap.app.core.api.OwnPrice
import org.openwebmap.app.core.api.PaidEnergy
import org.openwebmap.app.core.api.Span
import org.openwebmap.app.core.api.TripPrices
import org.openwebmap.app.core.api.costOf
import org.openwebmap.app.core.api.currencyFor
import org.openwebmap.app.core.api.formatCost
import org.openwebmap.app.core.api.formatUnitPrice
import org.openwebmap.app.core.api.fuelLabel
import org.openwebmap.app.core.api.reportedAt
import org.openwebmap.app.core.geo.countryName
import org.openwebmap.app.core.model.Route
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

/*
 * What a trip costs, after its litres or kWh (web: directions/TripCost.tsx): the user's own price,
 * else the published one around the start, else only a way to enter one.
 */

private fun date(at: Long, format: DateTimeFormatter, locale: Locale): String =
    Instant.ofEpochMilli(at).atZone(ZoneId.systemDefault()).format(format.withLocale(locale))

/** `used`: litres or kWh, from the least to the most, and `amount` as the line says it: "17–23". */
@Composable
internal fun TripCost(vm: AppViewModel, prices: TripPrices, route: Route, energy: PaidEnergy, used: Span<Double>, amount: String, online: Boolean, locale: Locale) {
    var open by remember { mutableStateOf(false) }
    val own = prices.own(energy)
    // asked again only for a trip from elsewhere, not for every route from here
    val from = Triple(vm.priceArea(route), energy, online)
    var found by remember { mutableStateOf<Pair<Any, OpenPrice?>?>(null) }
    val needed = online && energy != PaidEnergy.ELECTRIC && (own == null || open)
    if (needed) LaunchedEffect(from) { if (found?.first != from) found = from to vm.priceAround(route, energy) }
    val around = found?.takeIf { it.first == from }?.second
    val price = own?.price ?: around?.price
    val currency = own?.currency ?: around?.currency ?: "EUR"
    // (nothing yet: "enter a price" would turn into a cost a moment later)
    if (price == null && needed && found?.first != from && !open) return
    val line = if (price == null) stringResource(R.string.tripCostEnter) else listOfNotNull(
        stringResource(R.string.tripCost, formatCost(costOf(used, price), currency, locale)),
        if (prices.heads > 1) stringResource(R.string.tripCostEach, formatCost(costOf(used, price, prices.heads), currency, locale)) else null,
        own?.takeIf { it.isOld(System.currentTimeMillis()) }
            ?.let { stringResource(R.string.tripCostOld, date(it.at, DateTimeFormatter.ofPattern("LLL yyyy"), locale)) },
    ).joinToString(" · ")
    Text(
        line,
        Modifier.clickable(role = Role.Button) { open = true }.padding(vertical = 4.dp).testTag("tripCost"),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.primary,
    )
    if (open) CostDialog(route, energy, used, amount, prices, around, locale, onSave = vm::setTripPrices) { open = false }
}

@Composable
private fun CostDialog(
    route: Route, energy: PaidEnergy, used: Span<Double>, amount: String, prices: TripPrices, around: OpenPrice?, locale: Locale,
    onSave: (TripPrices) -> Unit, onDismiss: () -> Unit,
) {
    val own = prices.own(energy)
    var typed by remember { mutableStateOf(own?.price?.let(::number).orEmpty()) }
    var currency by remember { mutableStateOf(currencyFor(prices, energy, route.countries.firstOrNull())) }
    var people by remember { mutableStateOf(prices.heads) }
    val entered = typed.trim().replace(',', '.').toDoubleOrNull()?.takeIf { it > 0 && it <= MAX_PRICE }
    val inUnit = if (energy == PaidEnergy.ELECTRIC) R.string.energyKwh else R.string.energyLitres
    val unit = stringResource(inUnit, "").replace("≈", "").trim()
    // what the fields say now, before it is saved
    val counted = if (typed.isBlank()) around?.let { it.price to it.currency } else entered?.let { it to currency }

    @Composable
    fun note(text: AnnotatedString) =
        Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)

    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag("tripCostDialog"),
        title = { Text(stringResource(R.string.tripCostTitle)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                counted?.let { (price, code) ->
                    val sum = "${stringResource(inUnit, amount)} × ${formatUnitPrice(price, code, locale)}/$unit ≈ ${formatCost(costOf(used, price), code, locale)}"
                    val each = if (people > 1) " · " + stringResource(R.string.tripCostEach, formatCost(costOf(used, price, people), code, locale)) else ""
                    Text(sum + each, Modifier.testTag("tripCostSum"), style = MaterialTheme.typography.bodyLarge)
                }
                note(AnnotatedString(listOfNotNull(
                    stringResource(R.string.tripCostWithout),
                    if (energy == PaidEnergy.ELECTRIC) stringResource(R.string.tripCostPower) else null,
                    if (route.crossesBorder) stringResource(R.string.tripCostBorder) else null,
                ).joinToString(" ")))
                around?.let { note(aroundText(it, unit, locale)) }
                OutlinedTextField(
                    typed, { typed = it }, Modifier.fillMaxWidth().testTag("tripCostPrice"),
                    label = { Text(stringResource(R.string.tripCostYours, unit)) },
                    placeholder = around?.takeIf { it.currency == currency }?.let { { Text(String.format(locale, "%.3f", it.price)) } },
                    isError = typed.isNotBlank() && entered == null,
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                )
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ChoiceChip("${stringResource(R.string.tripCostCurrency)}: $currency", true, (CURRENCIES + currency).distinct().map { it to it }, "tripCostCurrency") { currency = it }
                    ChoiceChip("${stringResource(R.string.tripCostPeople)}: $people", people > 1, (1..MAX_PEOPLE).map { it to "$it" }, "tripCostPeople") { people = it }
                }
                note(AnnotatedString(listOfNotNull(
                    own?.let { stringResource(R.string.tripCostSaved, date(it.at, DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM), locale)) },
                    stringResource(R.string.tripCostOnDevice),
                    if (energy == PaidEnergy.ELECTRIC) null else stringResource(R.string.tripCostHint),
                ).joinToString(" ")))
            }
        },
        confirmButton = {
            TextButton({
                // (saved again, the price is confirmed: its date is new too)
                onSave(prices.with(energy, entered?.let { OwnPrice(it, currency, System.currentTimeMillis()) }).copy(people = people))
                onDismiss()
            }, enabled = typed.isBlank() || entered != null, modifier = Modifier.testTag("tripCostSave")) { Text(stringResource(R.string.save)) }
        },
        dismissButton = { TextButton(onDismiss) { Text(stringResource(android.R.string.cancel)) } },
    )
}

/** "SP95-E10, €1.96/l: the middle price at the stations around the start, reported 17 Dec, 09:40. Source: …" */
@Composable
private fun aroundText(open: OpenPrice, unit: String, locale: Locale): AnnotatedString {
    val price = "${fuelLabel(open.kind, open.station, open.source)}, ${formatUnitPrice(open.price, open.currency, locale)}/$unit"
    val credit = " ${stringResource(R.string.chargingSource)}: "
    val max = open.max
    if (max != null) {
        val note = stringResource(R.string.fuelMaxNote, countryName(max.country, locale), formatDay(max.validFrom, locale))
        return licensed("$price. $note$credit${FUEL_MAX_SOURCES[max.source] ?: max.source}")
    }
    val message = if (open.source?.snapshot == true) R.string.tripCostSnapshot else R.string.tripCostAround
    val note = stringResource(message, open.station?.let { reportedAt(it, open.kind, locale) }.orEmpty())
    val source = open.source ?: return AnnotatedString("$price: $note")
    return AnnotatedString("$price: $note$credit") + licensed(source.name, source.url)
}
