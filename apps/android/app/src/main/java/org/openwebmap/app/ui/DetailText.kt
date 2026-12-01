package org.openwebmap.app.ui

import android.telephony.PhoneNumberUtils
import java.text.DateFormatSymbols
import java.util.Calendar
import java.util.Locale

/** OpenStreetMap's day names, in the order of their rules. */
private val OSM_DAYS = mapOf(
    "Mo" to Calendar.MONDAY, "Tu" to Calendar.TUESDAY, "We" to Calendar.WEDNESDAY, "Th" to Calendar.THURSDAY,
    "Fr" to Calendar.FRIDAY, "Sa" to Calendar.SATURDAY, "Su" to Calendar.SUNDAY,
)
private val DAY_TOKEN = Regex("\\b(Mo|Tu|We|Th|Fr|Sa|Su)\\b")

/**
 * An `opening_hours` value as people read it: one rule a line (no stray spaces after the
 * `;`, a space after each comma), the days named in the app's language ("Di" for "Tu"), public holidays and "off" in
 * words. Anything else (times, months, comments) stays as the map has it.
 */
fun displayHours(value: String, locale: Locale, holidays: String, closed: String): String {
    val names = DateFormatSymbols.getInstance(locale).shortWeekdays
    return value.split(';').map { it.trim() }.filter { it.isNotEmpty() }.joinToString("\n") { rule ->
        DAY_TOKEN.replace(rule) { m -> names[OSM_DAYS.getValue(m.value)].trimEnd('.').ifEmpty { m.value } }
            .replace(Regex("\\bPH\\b"), holidays)
            .replace(Regex("\\b(off|closed)\\b"), closed)
            // "Mo, Di", "09:00-12:00, 14:00-18:00": the map writes them without the space
            .replace(Regex(",(?=\\S)"), ", ")
    }
}

/** Phone numbers as written for people ("+49 7121 371544"); several, one a line. */
fun displayPhone(value: String, country: String): String =
    value.split(';').map { it.trim() }.filter { it.isNotEmpty() }.joinToString("\n") { n ->
        runCatching { PhoneNumberUtils.formatNumber(n, country) }.getOrNull() ?: n
    }

/**
 * An address as it is read in its own country: without the country's name when it is the
 * device's ("Kaiserstraße, 72764 Reutlingen", not "…, Deutschland"); abroad it stays.
 */
fun shortAddress(address: String, language: Locale, deviceCountry: String = Locale.getDefault().country): String {
    if (deviceCountry.isEmpty()) return address
    val own = Locale("", deviceCountry).getDisplayCountry(language)
    val suffix = ", $own"
    return if (own.isNotEmpty() && address.endsWith(suffix)) address.removeSuffix(suffix) else address
}
