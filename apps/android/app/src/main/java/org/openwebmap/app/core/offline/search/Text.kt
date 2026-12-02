package org.openwebmap.app.core.offline.search

import java.text.Normalizer

/*
 * Port of apps/geocoder/src/text.rs: the region search index was written with the geocoder's
 * own folding and word splitting, so the phone must fold what is typed exactly the same way.
 * Both are checked against apps/geocoder/testdata/text-vectors.json.
 *
 * - lower case, diacritics removed (NFKD), ß → ss
 * - German digraphs like Lucene's GermanNormalizationFilter: "Koeln" and "Köln" are "koln"
 * - words split at everything that isn't a letter or digit; a word with inner punctuation
 *   ("Saint-Denis") also joined ("saintdenis")
 * - CJK ideographs, kana and hangul one token per character
 */

/** Latin, Greek and Cyrillic letters: the scripts whose diacritics are dropped ("é" = "e"). */
private fun stripsMarks(c: Int): Boolean = c in 0x0041..0x024F || c in 0x0370..0x03FF || c in 0x0400..0x052F ||
    c in 0x1E00..0x1FFF || c in 0x2C60..0x2C7F || c in 0xA720..0xA7FF

/** Unicode's combining marks (Mn, Mc, Me), as Rust's `is_combining_mark`. */
internal fun isCombiningMark(c: Int): Boolean = when (Character.getType(c)) {
    Character.NON_SPACING_MARK.toInt(), Character.COMBINING_SPACING_MARK.toInt(), Character.ENCLOSING_MARK.toInt() -> true
    else -> false
}

/** Rust's `char::is_alphanumeric`: the Alphabetic property or a number (Nd, Nl, No). */
internal fun isAlphanumeric(c: Int): Boolean = Character.isAlphabetic(c) || when (Character.getType(c)) {
    Character.DECIMAL_DIGIT_NUMBER.toInt(), Character.LETTER_NUMBER.toInt(), Character.OTHER_NUMBER.toInt() -> true
    else -> false
}

/** Hangul, kana, CJK ideographs incl. extensions A–H and compatibility. */
internal fun isCjk(c: Int): Boolean = c in 0x1100..0x11FF || c in 0x3040..0x30FF || c in 0x3130..0x318F ||
    c in 0x31F0..0x31FF || c in 0x3400..0x4DBF || c in 0x4E00..0x9FFF || c in 0xA960..0xA97F ||
    c in 0xAC00..0xD7AF || c in 0xD7B0..0xD7FF || c in 0xF900..0xFAFF || c in 0x20000..0x2FA1F ||
    c in 0x30000..0x323AF

/** Lower case, without diacritics of Latin/Greek/Cyrillic letters, ß → ss, German digraphs folded. */
fun fold(s: String): String {
    val out = StringBuilder(s.length)
    var strip = false
    var i = 0
    while (i < s.length) {
        val orig = s.codePointAt(i)
        i += Character.charCount(orig)
        if (orig < 0x80) {
            strip = stripsMarks(orig)
            out.append(Character.toLowerCase(orig.toChar()))
            continue
        }
        if (isCjk(orig)) {
            out.appendCodePoint(orig)
            strip = false
            continue
        }
        val decomposed = Normalizer.normalize(String(Character.toChars(orig)), Normalizer.Form.NFKD)
        var j = 0
        while (j < decomposed.length) {
            val c = decomposed.codePointAt(j)
            j += Character.charCount(c)
            if (isCombiningMark(c)) {
                if (!strip) out.appendCodePoint(c)
                continue
            }
            strip = stripsMarks(c)
            when (c) {
                'ß'.code, 'ẞ'.code -> out.append("ss")
                'ø'.code, 'Ø'.code -> out.append('o')
                'æ'.code, 'Æ'.code -> out.append("ae")
                'œ'.code, 'Œ'.code -> out.append("oe")
                'đ'.code, 'Đ'.code -> out.append('d')
                'ł'.code, 'Ł'.code -> out.append('l')
                'ı'.code -> out.append('i')
                else -> out.append(lowercase(c))
            }
        }
    }
    return germanDigraphs(out)
}

/** Rust's `char::to_lowercase` (the full mapping: "İ" → "i̇"). */
private fun lowercase(c: Int): String = String(Character.toChars(c)).lowercase(java.util.Locale.ROOT)

/** Lucene's GermanNormalizationFilter: "ae", "oe", "ue" lose the "e" unless after a diphthong. */
private fun germanDigraphs(s: CharSequence): String {
    val out = StringBuilder(s.length)
    // 0: none, 1: after a vowel that takes an umlaut, 2: after another vowel
    var st = 0
    for (c in s) {
        when (c) {
            'a', 'o' -> { st = 1; out.append(c) }
            'u' -> { st = if (st == 0) 1 else 2; out.append(c) }
            'e' -> { if (st != 1) out.append(c); st = 2 }
            'i', 'q', 'y' -> { st = 2; out.append(c) }
            else -> { st = 0; out.append(c) }
        }
    }
    return out.toString()
}

/**
 * Words of a text that has already been folded. Inner punctuation (one of `-'’./` between two
 * alphanumerics) splits the word, and the joined form follows its parts when `joined`.
 */
fun wordsFolded(s: String, joined: Boolean): List<String> {
    val out = ArrayList<String>()
    val cur = StringBuilder()
    val parts = ArrayList<String>()
    fun flush() {
        if (cur.isNotEmpty()) {
            parts += cur.toString()
            cur.setLength(0)
        }
        if (parts.size > 1 && joined) {
            val j = parts.joinToString("")
            out.addAll(parts)
            out += j
        } else {
            out.addAll(parts)
        }
        parts.clear()
    }
    val cps = s.codePoints().toArray()
    for ((i, c) in cps.withIndex()) {
        if (isCjk(c)) {
            flush()
            out += String(Character.toChars(c))
        } else if (isAlphanumeric(c) || isCombiningMark(c)) {
            cur.appendCodePoint(c)
        } else {
            val inner = (c == '-'.code || c == '\''.code || c == '’'.code || c == '.'.code || c == '/'.code) &&
                cur.isNotEmpty() && cps.getOrNull(i + 1)?.let(::isAlphanumeric) == true
            if (inner) {
                parts += cur.toString()
                cur.setLength(0)
            } else {
                flush()
            }
        }
    }
    flush()
    return out
}

/** Words of a raw text (folds first). */
fun words(s: String): List<String> = wordsFolded(fold(s), true)

/** House numbers compare without spaces and case: "12 a" = "12A". */
fun normHousenumber(s: String): String = buildString {
    s.codePoints().forEach { c -> if (!Character.isWhitespace(c) && !isRustWhitespace(c)) append(lowercase(c)) }
}

/** Postcodes compare without spaces and dashes: "1012 AB" = "1012ab". */
fun normPostcode(s: String): String = buildString {
    s.codePoints().forEach { c -> if (isAlphanumeric(c)) append(lowercase(c)) }
}

/** Folded text with words separated by single spaces (for whole-string comparisons). */
fun normPhrase(s: String): String = wordsFolded(fold(s), false).joinToString(" ")

/** Rust's `char::is_whitespace` (White_Space), which Java's isWhitespace misses for no-break spaces. */
private fun isRustWhitespace(c: Int): Boolean =
    c == 0x85 || c == 0xA0 || c == 0x1680 || c in 0x2000..0x200A || c == 0x2028 || c == 0x2029 || c == 0x202F ||
        c == 0x205F || c == 0x3000

/**
 * Levenshtein distance (with adjacent transpositions) of `a` and `b`, or of `a` and the closest
 * prefix of `b` when `prefix`; null if above `max`.
 */
fun editDistance(a: String, b: String, max: Int, prefix: Boolean): Int? {
    val x = a.codePoints().toArray()
    val y = b.codePoints().toArray()
    if (!prefix && kotlin.math.abs(x.size - y.size) > max) return null
    var prev2 = IntArray(0)
    var prev = IntArray(y.size + 1) { it }
    for (i in 1..x.size) {
        val cur = IntArray(y.size + 1) { i }
        for (j in 1..y.size) {
            val cost = if (x[i - 1] != y[j - 1]) 1 else 0
            cur[j] = minOf(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
            if (i > 1 && j > 1 && x[i - 1] == y[j - 2] && x[i - 2] == y[j - 1]) {
                cur[j] = minOf(cur[j], prev2[j - 2] + 1)
            }
        }
        if ((cur.minOrNull() ?: 0) > max) return null
        prev2 = prev
        prev = cur
    }
    val d = if (prefix) prev.minOrNull() ?: 0 else prev[y.size]
    return d.takeIf { it <= max }
}

/** The three-character chunks of a word, padded with \u0001 (apps/geocoder/src/offline.rs `trigrams`). */
fun trigrams(w: String): List<String> {
    val cps = IntArray(1) { 1 } + w.codePoints().toArray() + IntArray(1) { 1 }
    return (0..cps.size - 3).map { i -> String(cps, i, 3) }.distinct().sorted()
}

/** The first `n` characters (code points) of a word; null if it is shorter. */
fun firstChars(w: String, n: Int): String? {
    val count = w.codePointCount(0, w.length)
    if (count < n) return null
    return w.substring(0, w.offsetByCodePoints(0, n))
}
