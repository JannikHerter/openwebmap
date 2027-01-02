package org.openwebmap.app.core.text

import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.offline.search.isForeign
import org.openwebmap.app.core.offline.search.isSerbian
import org.openwebmap.app.core.offline.search.latin
import java.text.Normalizer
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
private val LATIN_LETTER = Regex("[A-Za-z\u00C0-\u017F]")

private const val FOREIGN = "[\u0370-\u03FF\u0400-\u052F\u0531-\u0587\u10D0-\u10F0]"

/** More than the letters of a road number ("ΕΟ56", "Мо"). */
private val FOREIGN_WORD = Regex("$FOREIGN{3}")

/** `text` with its Greek, Cyrillic, Georgian and Armenian words in Latin letters, as `country` writes them. */
fun latinText(text: String, country: String? = null): String {
    if (text.none(::isForeign)) return text
    val serbian = isSerbian(text, country.orEmpty())
    val cc = if (serbian) "rs" else country.orEmpty()
    return WORD.replace(text) { match ->
        val word = match.value
        if (word.none(::isForeign)) return@replace word
        val before = text.getOrNull(match.range.first - 1)
        val letters = when {
            serbian -> word.map { DIACRITICS[it] ?: it.toString() }.joinToString("")
            // (Bulgarian law: "София" is Sofia)
            country == "bg" && word.endsWith("ия", ignoreCase = true) -> word.dropLast(1) + "а"
            else -> word
        }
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

private val MARKS = Regex("[^\\p{L}\\p{N}]")
private val PIECES = Regex("[\\p{L}\\p{N}][\\p{L}\\p{M}\\p{N}.'-]*")

/** To compare spellings: "NIŠ" is "nis", "Блок 45" isn't "Blok 70". */
private fun plain(s: String): String =
    Normalizer.normalize(s.lowercase(Locale.ROOT).replace("đ", "d"), Normalizer.Form.NFD).replace(MARKS, "")

private fun isLatin(s: String) = s.none(::isForeign)

/** The Latin spelling a name brings itself: "Sofija" of "Софија / Sofija". */
private fun ownLatin(name: String, country: String?): String? {
    if (!FOREIGN_WORD.containsMatchIn(name) || !LATIN_LETTER.containsMatchIn(name)) return null
    val words = PIECES.findAll(name).map { it.value }.toList()
    return (1 until words.size).firstNotNullOfOrNull { i ->
        val halves = listOf(words.take(i).joinToString(" "), words.drop(i).joinToString(" "))
        halves.firstOrNull(::isLatin)?.takeIf { own -> halves.all { plain(latinText(it, country)) == plain(own) } }
    }
}

/** Another of the names that is this one in Latin letters: a sign with "Ниш" and "Niš". */
private fun twin(name: String, names: List<String>, country: String?): String? =
    if (!FOREIGN_WORD.containsMatchIn(name)) null
    else plain(latinText(name, country)).let { spelled -> names.firstOrNull { isLatin(it) && plain(it) == spelled } }

/**
 * "Ερμού (Ermou)". Road numbers and names that have a Latin spelling already, in them or among the
 * `names` shown with them, stay as they are.
 */
fun bothScripts(name: String, country: String? = null, names: List<String> = emptyList()): String {
    if (!FOREIGN_WORD.containsMatchIn(name) || ownLatin(name, country) != null || twin(name, names, country) != null) return name
    val spelled = latinText(name, country)
    return if ('(' in name) "$name / $spelled" else "$name ($spelled)"
}

/** The names of a road or on a sign, one that is there in both scripts once: "Ниш (Niš)". */
fun listInBothScripts(names: List<String>, country: String? = null): List<String> =
    // (where the first of the two is: some views show only the start of the list)
    names.map { n -> bothScripts(names.firstOrNull { twin(it, listOf(n), country) != null } ?: n, country) }.distinct()

private val NUMBER = Regex("^[0-9]+-?")

/** Words in these letters, "бул. Княгиня Мария Луиза", and what stands behind them: "Ниш", "/NIŠ". (A number's ending is one: "1η Κοινότητα".) */
private val WORDS = Regex("((?:[0-9]+-?)?$FOREIGN+(?:(?:\\.? |-)$FOREIGN+)*)(?=((?:, | ?/ ?)[^,/.;]+)?)")

/**
 * Which of the names stand in `text`, and where. The longest first: "Αθήνα - Πάτρα" and "Αθήνα" may both
 * be names of the road, but one that is part of the other there is no name of its own. The router doesn't
 * list every name it uses: the others are known by their letters ("Ниш/NIŠ" is one then).
 */
private fun namesIn(text: String, names: List<String>, country: String?): List<MatchResult> {
    val others = WORDS.findAll(text).toList().flatMap {
        val (word, behind) = it.destructured
        // (without the number too: that of "Е79-София" is the road's)
        val either = listOf(word, word.replace(NUMBER, ""))
        either.map { n -> n + behind }.firstOrNull { n -> ownLatin(n, country) != null }?.let(::listOf) ?: either
    }
    val found = (names + others).distinct().filter { it.isNotEmpty() && it in text }.sortedByDescending { it.length }
    if (found.isEmpty()) return emptyList()
    // (digits too: "Блок 4" isn't in "Блок 45")
    val pattern = Regex("(?<![\\p{L}0-9])(?:${found.joinToString("|") { Regex.escape(it) }})(?![\\p{L}0-9])")
    return pattern.findAll(text).toList()
}

/** Valhalla's instruction with `bothScripts` for each of the names in it. */
fun namesInBothScripts(text: String, names: List<String>, country: String? = null): String {
    if (isLatin(text)) return text
    val found = namesIn(text, names, country)
    val shown = found.map { it.value }
    var end = 0
    return buildString {
        for (m in found) {
            append(text, end, m.range.first).append(bothScripts(m.value, country, shown))
            end = m.range.last + 1
        }
        append(text, end, text.length)
    }
}

/** Between a name and the same one in the other script: "Ниш/Niš", "Niš, Ниш". */
private val BETWEEN = setOf(", ", "/", " / ", "/ ", " /")

/** What the voice says for it: Latin letters only, and a name in both scripts once. */
fun spokenNames(text: String, names: List<String>, country: String? = null): String {
    if (isLatin(text)) return text
    val parts = ArrayList<String>()
    var end = 0
    var last = ""
    for (m in namesIn(text, names, country)) {
        val between = text.substring(end, m.range.first)
        val once = if (between !in BETWEEN) null else twin(last, listOf(m.value), country) ?: twin(m.value, listOf(last), country)
        if (once != null) {
            parts[parts.lastIndex] = once
        } else {
            parts += between
            parts += ownLatin(m.value, country) ?: m.value
        }
        end = m.range.last + 1
        last = m.value
    }
    return latinText(parts.joinToString("") + text.substring(end), country)
}

/** The roads of "via …": "A2, Ерменски пат (Ermenski pat)" (web: `viaNames`). */
fun viaNames(route: Route): String =
    route.via.joinToString(", ") { bothScripts(it, route.roadCountries[it] ?: route.countries.singleOrNull()) }
