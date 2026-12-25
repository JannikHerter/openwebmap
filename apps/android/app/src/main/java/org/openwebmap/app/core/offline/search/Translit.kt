package org.openwebmap.app.core.offline.search

import java.util.Locale

/*
 * Port of engine/crates/owm-search/src/translit.rs for what is typed: Greek, Cyrillic and Georgian letters
 * in Latin ones. The names' Latin spellings, which differ by country, are in the region's
 * index already (`latn`). Both are checked against engine/crates/owm-search/testdata/text-vectors.json.
 */

/** Cyrillic letters' usual spelling; Serbian's own letters make it a Serbian text (`SERBIAN`). */
private val CYRILLIC: Map<Char, String> = mapOf(
    'а' to "a", 'б' to "b", 'в' to "v", 'г' to "g", 'ґ' to "g", 'д' to "d", 'е' to "e", 'э' to "e", 'ё' to "e",
    'є' to "ie", 'ж' to "zh", 'з' to "z", 'и' to "i", 'і' to "i", 'ї' to "i", 'й' to "y", 'ы' to "y", 'к' to "k",
    'л' to "l", 'м' to "m", 'н' to "n", 'о' to "o", 'п' to "p", 'р' to "r", 'с' to "s", 'т' to "t", 'у' to "u",
    'ў' to "u", 'ф' to "f", 'х' to "kh", 'ц' to "ts", 'ч' to "ch", 'ш' to "sh", 'щ' to "shch", 'ъ' to "", 'ь' to "",
    'ю' to "yu", 'я' to "ya", 'ђ' to "d", 'ј' to "j", 'љ' to "lj", 'њ' to "nj", 'ћ' to "c", 'џ' to "dz", 'ѓ' to "gj",
    'ќ' to "kj", 'ѕ' to "dz",
)
private val SERBIAN: Map<Char, String> = mapOf('ж' to "z", 'ч' to "c", 'ц' to "c", 'ш' to "s", 'х' to "h")

private val GEORGIAN = listOf(
    "a", "b", "g", "d", "e", "v", "z", "t", "i", "k", "l", "m", "n", "o", "p", "zh", "r", "s", "t", "u",
    "p", "k", "gh", "q", "sh", "ch", "ts", "dz", "ts", "ch", "kh", "j", "h",
)

private val GREEK: Map<Char, String> = mapOf(
    'α' to "a", 'β' to "v", 'γ' to "g", 'δ' to "d", 'ε' to "e", 'ζ' to "z", 'η' to "i", 'ι' to "i", 'θ' to "th",
    'κ' to "k", 'λ' to "l", 'μ' to "m", 'ν' to "n", 'ξ' to "x", 'ο' to "o", 'ω' to "o", 'π' to "p", 'ρ' to "r",
    'σ' to "s", 'τ' to "t", 'υ' to "y", 'φ' to "f", 'χ' to "ch", 'ψ' to "ps",
)
private val ACCENTED: Map<Char, Char> = mapOf(
    'ά' to 'α', 'έ' to 'ε', 'ή' to 'η', 'ί' to 'ι', 'ϊ' to 'ι', 'ΐ' to 'ι', 'ό' to 'ο', 'ύ' to 'υ', 'ϋ' to 'υ',
    'ΰ' to 'υ', 'ώ' to 'ω', 'ς' to 'σ',
)

/** With a diaeresis a letter is no part of a diphthong. */
private const val APART = "ϊΐϋΰ"
private const val VOICELESS = "θκξπστφχψ"

private fun base(c: Char): Char = ACCENTED[c] ?: c

/** The Greek letters from `i` on: their Latin letters and how many they are. */
private fun greek(s: String, i: Int): Pair<String, Int>? {
    val c = base(s[i])
    val next = s.getOrNull(i + 1)
    if (next != null && s[i] !in APART && next !in APART) {
        val n = base(next)
        val after = s.getOrNull(i + 2)?.let(::base)
        // αυ, ευ, ηυ: "f" before a voiceless letter and at the end, else "v"
        if (n == 'υ' && s[i] in "αεη") {
            val vowel = when (c) {
                'α' -> "a"
                'ε' -> "e"
                else -> "i"
            }
            return vowel + (if (after == null || !after.isLetter() || after in VOICELESS) "f" else "v") to 2
        }
        val starts = i == 0 || !s[i - 1].isLetter()
        val ends = after == null || !after.isLetter()
        when {
            c == 'ο' && n == 'υ' -> return "ou" to 2
            c == 'γ' && n == 'γ' -> return "ng" to 2
            c == 'γ' && n == 'ξ' -> return "nx" to 2
            c == 'γ' && n == 'χ' -> return "nch" to 2
            c == 'μ' && n == 'π' && (starts || ends) -> return "b" to 2
        }
    }
    return GREEK[c]?.let { it to 1 }
}

/** `s` in Latin letters, in lower case, or null if it has no Greek, Cyrillic or Georgian letters. */
fun latin(s: String): String? {
    if (s.none { it in '\u0370'..'\u03FF' || it in '\u0400'..'\u052F' || it in '\u10D0'..'\u10F0' }) return null
    val low = s.lowercase(Locale.ROOT)
    val serbian = low.any { it in "ђјљњћџ" }
    return buildString {
        var i = 0
        while (i < low.length) {
            val c = low[i]
            val g = greek(low, i)
            if (g != null) {
                append(g.first)
                i += g.second
                continue
            }
            append((if (serbian) SERBIAN[c] else null) ?: CYRILLIC[c] ?: GEORGIAN.getOrNull(c - '\u10D0') ?: c)
            i++
        }
    }
}
