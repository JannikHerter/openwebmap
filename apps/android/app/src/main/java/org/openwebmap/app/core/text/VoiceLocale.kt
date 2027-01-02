package org.openwebmap.app.core.text

import java.util.Locale

/** ISO 639-2 has a second code for these languages, from their English names. Java doesn't know it. */
private val SECOND_CODES = mapOf(
    "alb" to "sq", "arm" to "hy", "baq" to "eu", "bur" to "my", "chi" to "zh", "cze" to "cs", "dut" to "nl",
    "fre" to "fr", "geo" to "ka", "ger" to "de", "gre" to "el", "ice" to "is", "mac" to "mk", "mao" to "mi",
    "may" to "ms", "per" to "fa", "rum" to "ro", "slo" to "sk", "tib" to "bo", "wel" to "cy",
)

private val languages by lazy {
    SECOND_CODES + Locale.getISOLanguages().filter { it.length == 2 }.map(::Locale)
        .mapNotNull { locale -> runCatching { locale.isO3Language to locale.language }.getOrNull() }
}

private val countries by lazy {
    Locale.getISOCountries().map { Locale("", it) }
        .mapNotNull { locale -> runCatching { locale.isO3Country to locale.country }.getOrNull() }.toMap()
}

/**
 * The locale of a text-to-speech voice with the two-letter codes of every other locale. Samsung's
 * engine names its voices `deu_DEU_f00`: [Locale] neither finds such a voice equal to `de_DE` nor
 * has a name to show for it. What has no two-letter code (Filipino, `fil`) stays.
 */
fun voiceLocale(locale: Locale): Locale {
    val language = if (locale.language.length == 3) languages[locale.language] else null
    val country = if (locale.country.length == 3) countries[locale.country] else null
    if (language == null && country == null) return locale
    return Locale(language ?: locale.language, country ?: locale.country)
}
