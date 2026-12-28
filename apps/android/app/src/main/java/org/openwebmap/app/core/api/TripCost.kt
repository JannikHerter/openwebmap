package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.CarFuel
import java.text.NumberFormat
import java.util.Currency
import java.util.Locale
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.roundToLong

/*
 * What a trip's fuel or electricity costs: the energy estimate times one price per litre or kWh,
 * the user's own or a published one near the start (docs/data-sources/fuel.md#trip-cost). A port
 * of the web app's directions/tripCost.ts.
 */

/** What is paid for: a petrol hybrid fills up with petrol. */
enum class PaidEnergy { PETROL, DIESEL, ELECTRIC }

val CarFuel.paid: PaidEnergy get() = if (this == CarFuel.DIESEL) PaidEnergy.DIESEL else PaidEnergy.PETROL

/** The user's price per litre or kWh, in `currency` (ISO 4217), and when they entered it (ms). */
@Serializable
data class OwnPrice(val price: Double, val currency: String, val at: Long) {
    val usable: Boolean get() = price > 0 && price <= MAX_PRICE && Regex("[A-Z]{3}").matches(currency)

    /** Prices move: one from longer ago shows its month next to the cost. */
    fun isOld(nowMs: Long) = nowMs - at > 180 * 86_400_000L
}

/** Any currency's litre: 600 forints. */
const val MAX_PRICE = 10_000.0
const val MAX_PEOPLE = 9

/** On this phone only, never part of a link. */
@Serializable
data class TripPrices(val petrol: OwnPrice? = null, val diesel: OwnPrice? = null, val electric: OwnPrice? = null, val people: Int = 1) {
    fun own(energy: PaidEnergy): OwnPrice? = when (energy) {
        PaidEnergy.PETROL -> petrol
        PaidEnergy.DIESEL -> diesel
        PaidEnergy.ELECTRIC -> electric
    }?.takeIf { it.usable }

    fun with(energy: PaidEnergy, own: OwnPrice?): TripPrices = when (energy) {
        PaidEnergy.PETROL -> copy(petrol = own)
        PaidEnergy.DIESEL -> copy(diesel = own)
        PaidEnergy.ELECTRIC -> copy(electric = own)
    }

    /** People sharing the cost. */
    val heads: Int get() = if (people in 1..MAX_PEOPLE) people else 1
}

/** Where people don't pay in euros. */
private val OTHER_CURRENCIES = mapOf(
    "al" to "ALL", "am" to "AMD", "ba" to "BAM", "ch" to "CHF", "cz" to "CZK", "dk" to "DKK", "fo" to "DKK", "gb" to "GBP", "ge" to "GEL",
    "gg" to "GBP", "gi" to "GIP", "hu" to "HUF", "im" to "GBP", "is" to "ISK", "je" to "GBP", "li" to "CHF", "md" to "MDL", "mk" to "MKD",
    "no" to "NOK", "pl" to "PLN", "ro" to "RON", "rs" to "RSD", "se" to "SEK", "tr" to "TRY",
)
val CURRENCIES: List<String> = (OTHER_CURRENCIES.values + "EUR").distinct().sorted()

/** The currency to offer first: the one used before, else that of the country of the start. */
fun currencyFor(prices: TripPrices, energy: PaidEnergy, country: String?): String =
    (listOf(energy) + PaidEnergy.entries).firstNotNullOfOrNull { prices.own(it) }?.currency ?: OTHER_CURRENCIES[country] ?: "EUR"

/** A published price near the start, per litre in the local currency: a `station`'s, or a country's official maximum (`max`). */
data class OpenPrice(val price: Double, val kind: String, val station: FuelStation? = null, val source: FuelSource? = null, val max: FuelMaxPrices? = null) {
    val currency: String get() = station?.currency ?: "EUR"
}

/** The box to ask for prices in, about 30 km wide. Rounded, so that it doesn't tell the start. */
fun boxAtStart(start: LngLat): BBox {
    val x = Math.round(start.lon * 10) / 10.0
    val y = Math.round(start.lat * 10) / 10.0
    return BBox(x - 0.15, y - 0.15, x + 0.15, y + 0.15)
}

/**
 * The middle one of the stations' own prices there, else the official maximum price. A price that
 * a station really has, not an average. Only stations of the start's country, whose publisher the
 * answer names: MTS-K's prices may only be shown with their station. Compare prices only in
 * the start country's currency. Only older euro feeds may omit the currency.
 */
fun openPrice(answer: FuelResponse, energy: PaidEnergy, country: String?): OpenPrice? {
    if (energy == PaidEnergy.ELECTRIC || country == null) return null
    val currency = OTHER_CURRENCIES[country] ?: "EUR"
    val kinds = if (energy == PaidEnergy.DIESEL) listOf("diesel") else listOf("e10", "e5", "petrol")
    val near = answer.stations.filter { it.country == country && it.currency == currency && it.source in answer.sources }
    for (kind in kinds) {
        // (a price with service is dearer)
        val sold = near.filter { kind in it.prices && kind !in it.served }.sortedBy { it.prices.getValue(kind) }
        val station = sold.getOrNull((sold.size - 1) / 2) ?: continue
        return OpenPrice(station.prices.getValue(kind), kind, station, answer.sources[station.source])
    }
    val cap = answer.max.firstOrNull { it.country == country } ?: return null
    val kind = kinds.firstOrNull { it in cap.prices } ?: return null
    return OpenPrice(cap.prices.getValue(kind), kind, max = cap)
}

/** Two digits that count, of the most it can cost: the estimate is no better than that. */
fun costOf(used: Span<Double>, price: Double, people: Int = 1): Span<Double> {
    val most = used.high * price / people
    val step = max(0.01, 10.0.pow(floor(log10(most)) - 1))
    fun round(v: Double) = ((v / step).roundToLong() * step * 100).roundToLong() / 100.0
    return Span(round(used.low * price / people), round(most))
}

/** "€11", "€7.00–9.20", "11 €", "HUF 4,500" */
fun formatCost(cost: Span<Double>, currency: String, locale: Locale): String {
    val digits = if (cost.high < 10) 2 else 0
    fun NumberFormat.exact() = apply {
        minimumFractionDigits = digits
        maximumFractionDigits = digits
    }
    val plain = NumberFormat.getNumberInstance(locale).exact()
    val text = money(currency, locale).exact().format(cost.high)
    val low = plain.format(cost.low)
    val high = plain.format(cost.high)
    return if (low == high) text else text.replace(high, "$low–$high")
}

/** "€1.789", "0,35 €": a price per litre or kWh. */
fun formatUnitPrice(price: Double, currency: String, locale: Locale): String = money(currency, locale).apply {
    minimumFractionDigits = 2
    maximumFractionDigits = 3
}.format(price)

private fun money(code: String, locale: Locale) = NumberFormat.getCurrencyInstance(locale).apply {
    runCatching { currency = Currency.getInstance(code) }
}
