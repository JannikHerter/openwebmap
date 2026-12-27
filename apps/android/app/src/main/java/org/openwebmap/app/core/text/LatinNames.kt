package org.openwebmap.app.core.text

import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.offline.search.isForeign
import org.openwebmap.app.core.offline.search.isSerbian
import org.openwebmap.app.core.offline.search.latin
import java.util.Locale

/*
 * Port of apps/web/src/lib/latin.ts: names in Greek, Cyrillic, Georgian and Armenian letters for people
 * who don't read them: with the Latin spelling beside them on the screen, and only that for the voice.
 * No language of the app is written in these letters; one that is keeps its own names alone.
 */

/** Serbian Latin with its diacritics, which the search's spelling (Translit.kt) leaves out. */
private val DIACRITICS = mapOf(
    'ж' to "ž", 'ч' to "č", 'ш' to "š", 'ћ' to "ć", 'ђ' to "đ", 'џ' to "dž",
    'Ж' to "Ž", 'Ч' to "Č", 'Ш' to "Š", 'Ћ' to "Ć", 'Ђ' to "Đ", 'Џ' to "Dž",
)
private val WORD = Regex("\\p{L}+")
private val LATIN_WORD = Regex("[A-Za-z\u00C0-\u017F]{3}")

/** More than the letters of a road number ("ΕΟ56", "Мо"). */
private val FOREIGN_WORD = Regex("[\u0370-\u03FF\u0400-\u052F\u0531-\u0587\u10D0-\u10F0]{3}")

/** `text` with its Greek, Cyrillic, Georgian and Armenian words in Latin letters, as `country` writes them. */
fun latinText(text: String, country: String? = null): String {
    if (text.none(::isForeign)) return text
    val serbian = isSerbian(text, country.orEmpty())
    val cc = if (serbian) "rs" else country.orEmpty()
    return WORD.replace(text) { match ->
        val word = match.value
        if (word.none(::isForeign)) return@replace word
        val before = text.getOrNull(match.range.first - 1)
        val letters = if (serbian) word.map { DIACRITICS[it] ?: it.toString() }.joinToString("") else word
        // (the letter of a house number starts no word: "3Ե" is "3e")
        val out = if (before?.isDigit() == true) latin("0$letters", cc)?.drop(1) else latin(letters, cc)
        val low = out ?: letters.lowercase(Locale.ROOT)
        // (Georgian has no capitals: every word of a name gets one, but not the end of "1-ლი")
        val georgian = word[0] in '\u10D0'..'\u10F0'
        when {
            !georgian && word.length > 1 && word.all { it.isUpperCase() } -> low.uppercase(Locale.ROOT)
            if (georgian) !(before == '-' && text.getOrNull(match.range.first - 2)?.isDigit() == true) else word[0].isUpperCase() -> low.replaceFirstChar { it.uppercase(Locale.ROOT) }
            else -> low
        }
    }
}

/** "Ερμού (Ermou)". Road numbers and names that have a Latin spelling already stay as they are. */
fun bothScripts(name: String, country: String? = null): String {
    if (!FOREIGN_WORD.containsMatchIn(name) || LATIN_WORD.containsMatchIn(name)) return name
    val spelled = latinText(name, country)
    return if ('(' in name) "$name / $spelled" else "$name ($spelled)"
}

/** Valhalla's instruction with `bothScripts` for each of the names in it. */
fun namesInBothScripts(text: String, names: List<String>, country: String? = null): String {
    // the longest first: "Αθήνα - Πάτρα" and "Αθήνα" may both be names of the road
    val found = names.distinct().filter { bothScripts(it, country) != it }.sortedByDescending { it.length }
    if (found.isEmpty()) return text
    val pattern = Regex("(?<!\\p{L})(?:${found.joinToString("|") { Regex.escape(it) }})(?!\\p{L})")
    return pattern.replace(text) { bothScripts(it.value, country) }
}

/** The roads of "via …": "A2, Ерменски пат (Ermenski pat)" (web: `viaNames`). */
fun viaNames(route: Route): String =
    route.via.joinToString(", ") { bothScripts(it, route.countries.singleOrNull()) }
