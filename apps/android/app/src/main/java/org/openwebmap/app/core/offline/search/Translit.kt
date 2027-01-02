package org.openwebmap.app.core.offline.search

import java.util.Locale

/*
 * Port of engine/crates/owm-search/src/translit.rs for what is typed: Greek, Cyrillic, Georgian and
 * Armenian letters in Latin ones. The names' Latin spellings are in the region's index already (`latn`);
 * the country is for the names on the screen and for the voice (core/text/LatinNames.kt). Both are checked against engine/crates/owm-search/testdata/text-vectors.json.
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

/** Where the letters are written differently (translit.rs has Ukraine and Belarus too, no country of ours). */
private val BY_COUNTRY: Map<String, Map<Char, String>> = mapOf(
    "bg" to mapOf('х' to "h", 'щ' to "sht", 'ъ' to "a", 'ь' to "y"),
    "mk" to mapOf('х' to "h", 'ц' to "c", 'џ' to "dzh"),
) + listOf("rs", "me", "ba", "xk", "hr").associateWith { SERBIAN }

/** Whether a text is Serbian: by its country, or by the letters that only Serbian and its neighbours have. */
internal fun isSerbian(s: String, country: String): Boolean =
    if (country.isEmpty()) s.any { it.lowercaseChar() in "ђјљњћџ" } else BY_COUNTRY[country] === SERBIAN

private val GEORGIAN = listOf(
    "a", "b", "g", "d", "e", "v", "z", "t", "i", "k", "l", "m", "n", "o", "p", "zh", "r", "s", "t", "u",
    "p", "k", "gh", "q", "sh", "ch", "ts", "dz", "ts", "ch", "kh", "j", "h",
)

private val ARMENIAN = listOf(
    "a", "b", "g", "d", "e", "z", "e", "y", "t", "zh", "i", "l", "kh", "ts", "k", "h", "dz", "gh", "ch", "m",
    "y", "n", "sh", "o", "ch", "p", "j", "r", "s", "v", "t", "r", "ts", "v", "p", "k", "o", "f", "ev",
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

/** The Armenian letters from `i` on: their Latin letters and how many they are. */
private fun armenian(s: String, i: Int): Pair<String, Int>? {
    val one = ARMENIAN.getOrNull(s[i] - '\u0561') ?: return null
    val next = s.getOrNull(i + 1)
    // the letter of a house number starts no word: "3Ե" is "3e", as people type it
    val starts = i == 0 || !s[i - 1].isLetterOrDigit()
    return when {
        s[i] == 'ո' && next == 'ւ' -> "u" to 2
        s[i] == 'ե' && starts -> "ye" to 1
        s[i] == 'և' && starts -> "yev" to 1
        s[i] == 'ո' && starts && next != 'վ' -> "vo" to 1
        else -> one to 1
    }
}

/** Greek, Cyrillic, Georgian and Armenian letters. */
internal fun isForeign(c: Char): Boolean =
    c in '\u0370'..'\u03FF' || c in '\u0400'..'\u052F' || c in '\u0531'..'\u0587' || c in '\u10D0'..'\u10F0'

/**
 * `s` in Latin letters as written in the country (lower case code; "" if it isn't known), in lower
 * case, or null if it has no Greek, Cyrillic, Georgian or Armenian letters.
 */
fun latin(s: String, country: String = ""): String? {
    if (s.none(::isForeign)) return null
    val low = s.lowercase(Locale.ROOT)
    val own = BY_COUNTRY[country] ?: if (isSerbian(low, country)) SERBIAN else emptyMap()
    return buildString {
        var i = 0
        while (i < low.length) {
            val c = low[i]
            val g = greek(low, i) ?: armenian(low, i)
            if (g != null) {
                append(g.first)
                i += g.second
                continue
            }
            append(own[c] ?: CYRILLIC[c] ?: GEORGIAN.getOrNull(c - '\u10D0') ?: c)
            i++
        }
    }
}
