package org.openwebmap.app.core.place

import org.openwebmap.app.core.api.PlaceFact
import org.openwebmap.app.core.api.PlaceFacts
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.DistanceUnits
import java.math.RoundingMode
import java.text.NumberFormat
import java.util.Locale

/*
 * A port of the web app's apps/web/src/place/facts.ts: up to four facts about a sight or a town,
 * from its Wikidata item (apps/places/src/facts.ts chooses them by the kind of place) and, for
 * how high a peak, a pass or a hut is, from OpenStreetMap.
 */

/** The facts this app has words for (ui/PlaceExtras.kt `factLabel`); a newer service may know more. */
val FACT_IDS = setOf(
    "population", "visitors", "students", "capacity", "elevation", "height", "length", "area", "depth", "prominence",
    "opened", "began", "founded", "architect", "creator", "style",
)

/** Places people climb to: OSM's `ele` (metres) is their first fact. */
private val UP_THERE = Regex("natural=(peak|volcano|saddle)|mountain_pass=.*|tourism=(alpine_hut|wilderness_hut|viewpoint)")
private val ELE = Regex("""(-?\d{1,4})(?:[.,](\d+))?(?: ?m)?""")

private fun mappedElevation(place: Place): Double? {
    if (!UP_THERE.matches(place.category.orEmpty())) return null
    val (whole, part) = ELE.matchEntire(place.tags["ele"].orEmpty().trim())?.destructured ?: return null
    return "$whole.${part.ifEmpty { "0" }}".toDouble()
}

/** The card's facts: OSM's elevation first, then what the service answered; four at most. */
fun cardFacts(place: Place, known: PlaceFacts?): List<PlaceFact> {
    val items = known?.items.orEmpty().filter { it.id in FACT_IDS }
    val mapped = mappedElevation(place) ?: return items
    return listOf(PlaceFact("elevation", mapped)) + items.filter { it.id != "elevation" }.take(3)
}

private fun size(value: Double, unit: String, digits: Int, locale: Locale): String {
    val format = NumberFormat.getNumberInstance(locale).apply {
        maximumFractionDigits = digits
        roundingMode = RoundingMode.HALF_UP
    }
    return "${format.format(value)} $unit"
}

private fun height(m: Double, miles: Boolean, digits: Int, locale: Locale) =
    if (miles) size(m / 0.3048, "ft", 0, locale) else size(m, "m", digits, locale)

private fun area(m2: Double, miles: Boolean, locale: Locale): String {
    val large = m2 / (if (miles) 2589988.11 else 1e6)
    return when {
        large >= 1 -> size(large, if (miles) "mi²" else "km²", if (large < 100) 1 else 0, locale)
        miles -> size(m2 / 4046.856, "ac", 1, locale)
        m2 >= 1e4 -> size(m2 / 1e4, "ha", 1, locale)
        else -> size(m2, "m²", 0, locale)
    }
}

/**
 * A fact's value as the card shows it: "330 m", "1889", "13th century", "1,087,353 (2023)".
 * [decade] and [century] put the number into the UI language's words.
 */
fun factValue(fact: PlaceFact, units: DistanceUnits, locale: Locale, decade: (String) -> String, century: (String) -> String): String {
    val value = fact.value ?: return fact.text.orEmpty()
    val miles = units == DistanceUnits.MILES
    val digits = if (value < 100) 1 else 0
    return when (fact.id) {
        "opened", "began", "founded" -> when (fact.precision) {
            "decade" -> decade(value.toInt().toString())
            "century" -> ordinal(century(value.toInt().toString()))
            else -> value.toInt().toString()
        }
        "elevation", "prominence" -> height(value, miles, 0, locale)
        "height", "depth" -> height(value, miles, digits, locale)
        "length" -> {
            val large = value / (units.kmPerUnit * 1000)
            if (if (miles) large < 0.25 else large < 1) height(value, miles, digits, locale)
            else size(large, units.symbol, if (large < 100) 1 else 0, locale)
        }
        "area" -> area(value, miles, locale)
        else -> NumberFormat.getIntegerInstance(locale).format(value.toLong()) + (fact.year?.let { " ($it)" } ?: "")
    }
}

/** "1th", "2th", "3th" and "21th" exist in English only. */
private fun ordinal(text: String) = Regex("""\b(2?1|2|3)th""").replace(text) {
    val n = it.groupValues[1]
    n + if (n.endsWith("1")) "st" else if (n == "2") "nd" else "rd"
}
