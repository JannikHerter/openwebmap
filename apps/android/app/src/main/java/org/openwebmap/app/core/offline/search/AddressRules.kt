package org.openwebmap.app.core.offline.search

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/*
 * Port of engine/crates/owm-search/src/countries.rs: how addresses are written in each country. The table
 * itself (countries.json) isn't in the app: a region's search index has the rows of its
 * countries (`address_rules` in its meta table). Both are checked against
 * engine/crates/owm-search/testdata/address-vectors.json.
 */

/** A row of countries.json; `address` (the order) is only for display, see core/text/AddressOrder.kt. */
@Serializable
data class CountryRules(
    val postcodes: List<String> = emptyList(),
    val address: String? = null,
    val omit: List<String> = emptyList(),
    val kinds: List<String> = emptyList(),
    val same: List<String> = emptyList(),
    val glued: List<String> = emptyList(),
    val two_numbers: Boolean = false,
    val blocks: List<String> = emptyList(),
    val flats: List<String> = emptyList(),
    val numbered: List<String> = emptyList(),
    val quarters: List<String> = emptyList(),
    val letters: List<String> = emptyList(),
    val languages: List<String> = emptyList(),
)

/** The words of a folded query and what stands before each: ' ', ',', '/', '-' or '.'. */
data class QueryWords(
    val words: List<String>,
    val seps: List<Char>,
    // "13-AE" can mean house "13-ae", while the town in "5-Koeln" must still match "Köln".
    val numberWords: List<String> = words,
) {
    fun take(n: Int) = if (words.size <= n) this else filter { it < n }

    /** Which words are kept, by index. */
    fun filter(keep: (Int) -> Boolean): QueryWords {
        val out = Builder()
        for (i in words.indices) if (keep(i)) out.appendFrom(this, i)
        return out.build()
    }

    /** Keep a word's spelling with it when a rewrite drops or inserts other words. */
    internal class Builder {
        val words = ArrayList<String>()
        private val seps = ArrayList<Char>()
        private var numbers: ArrayList<String>? = null

        fun append(word: String, sep: Char, number: String = word) {
            if (number != word && numbers == null) numbers = ArrayList(words)
            words += word
            seps += sep
            numbers?.add(number)
        }

        fun appendFrom(q: QueryWords, i: Int) = append(q.words[i], q.seps[i], q.numberWords[i])

        fun joinLast(word: String) {
            words[words.lastIndex] += word
            numbers?.let { it[it.lastIndex] += word }
        }

        fun build() = QueryWords(words, seps, numbers ?: words)
    }

    companion object {
        fun of(raw: String): QueryWords {
            val folded = foldLetters(raw).toString()
            val terms = wordsFolded(folded, false)
            val out = Builder()
            var at = 0
            for ((i, w) in terms.withIndex()) {
                val start = folded.indexOf(w, at).let { if (it < 0) at else it }
                val gap = folded.substring(at, start)
                var sep = SEPARATORS.firstOrNull { it in gap } ?: ' '
                // ("ul. Długa": a dot and a space separate words like a space does)
                if (sep != ',' && gap.any { it.isWhitespace() }) sep = ' '
                val name = if ('e' in w) germanDigraphs(StringBuilder(w)) else w
                val number = name != w && (w.first() in '0'..'9' || (i > 0 && sep in "-/" && isHnWord(out.words[i - 1])))
                out.append(name, sep, if (number) w else name)
                at = start + w.length
            }
            return out.build()
        }

        /** Words with spaces between them. */
        fun spaced(words: List<String>) = QueryWords(words, words.map { ' ' })

        private val SEPARATORS = charArrayOf(',', '/', '-', '.')
    }
}

internal fun isDigits(w: String) = w.all { it in '0'..'9' }

internal fun isLetters(w: String) = w.codePoints().allMatch { Character.isAlphabetic(it) }

/** A postcode pattern: its parts and what stands between them (' ' or '-'). */
private data class PostcodePattern(val parts: List<String>, val sep: Char) {
    private val whole = parts.joinToString("")

    /** Malta's "VLT 1117": any word before a number looks like one ("Rue du Lac 1003 Lausanne"). */
    val anyWord = parts.size > 1 && parts[0].all { it == 'a' }

    /** Fewer than four digits (Iceland, Faroe Islands). */
    val short = whole.length < 4 && whole.all { it == '9' }

    /** How many of the words from `i` on are this postcode, or 0. */
    fun matches(q: QueryWords, i: Int): Int = when {
        parts.size > 1 && partMatches(whole, q.words[i]) -> 1
        i + parts.size <= q.words.size &&
            parts.indices.all { k -> partMatches(parts[k], q.words[i + k]) && (k == 0 || q.seps[i + k] == sep) } -> parts.size
        else -> 0
    }

    companion object {
        fun of(p: String): PostcodePattern {
            val sep = if ('-' in p) '-' else ' '
            return PostcodePattern(p.split(sep), sep)
        }

        fun partMatches(pattern: String, word: String): Boolean = pattern.length == word.length &&
            pattern.indices.all { i ->
                val c = word[i]
                when (pattern[i]) {
                    '9' -> c in '0'..'9'
                    'a' -> c in 'a'..'z'
                    'x' -> c in 'a'..'z' || c in 'A'..'Z' || c in '0'..'9'
                    else -> c == pattern[i]
                }
            } &&
            // four letters after "A99" are a word, not the end of an Eircode
            ('x' !in pattern || word.any { it in '0'..'9' })
    }
}

/** Words before a house number: "no. 12", "č. 12", "nr 12", "№ 12", "αρ. 12". */
private val NUMBER_WORDS = setOf("n", "no", "nr", "nro", "num", "numero", "c", "cp", "br", "бр", "αρ", "д")

/** Words before a flat's, floor's or staircase's number ("Flat 3", "byt 5", "piso 2"). */
private val UNIT_WORDS = setOf(
    "flat", "apt", "apartment", "unit", "floor", "byt", "lok", "lokal", "mieszkanie", "piso", "puerta",
    "escalera", "esc", "scala", "interno", "int", "appt", "etage", "kv", "кв", "ап", "ет", "вх", "bus",
    "bte", "ap", "kat", "daire",
)

/** Suffixes of a house number that are written apart ("12 bis"). */
internal val NUMBER_SUFFIXES = setOf("bis", "ter", "quater")

/** Other ways to write some words, each with its alternatives. */
internal typealias SameWords = Map<String, List<String>>

/**
 * A query rewritten for a second search; [country]: only in this one, which the query named
 * ("Lizbon, Portekiz"); [whole]: "35/5" is one house's number, not number 35 (or 5) with a flat;
 * [quarter]: left out of the words, only houses in this quarter; [postcode]: the town is left out
 * of the words, only houses with this postcode (in one word).
 */
data class Rewrite(
    val query: QueryWords,
    val same: Map<String, List<String>>,
    val country: String? = null,
    val whole: Boolean = false,
    val quarter: List<String> = emptyList(),
    val postcode: String? = null,
)

/** Whether one of the words may be a street's name: no number and no single letter. */
private fun hasName(words: List<String>) = words.any { it.codePointCount(0, it.length) > 1 && isLetters(it) }

/** Whether word [i] is the second half of a number written with a slash or dash ("35/5", "94-90"). */
internal fun isNumberPair(q: QueryWords, i: Int) =
    i > 0 && i < q.words.size && q.seps[i] in "/-" && isHnWord(q.words[i - 1]) && isHnWord(q.words[i])

/**
 * The rules of a region's countries together. [countryWords]: the countries' names that their
 * places aren't found by, and their codes ("almanya" → "de").
 */
class AddressRules(private val countries: Map<String, CountryRules>, private val countryWords: Map<String, String> = emptyMap()) {
    private val patterns: List<PostcodePattern>
    private val omit = HashSet<String>()
    private val same = HashMap<String, ArrayList<String>>()
    private val glued = HashSet<String>()
    private val blocks = HashSet<String>()
    private val flats = countries.values.flatMap { it.flats }
    private val numbered = countries.values.flatMapTo(HashSet()) { it.numbered.map(::fold) }
    private val quarters = countries.values.flatMapTo(HashSet()) { it.quarters.map(::fold) }
    /** "ag" → "aargau": the letters of a canton or the country behind a town, only this way round. */
    private val letters = HashMap<String, ArrayList<String>>()
    private val twoNumbers = countries.filterValues { it.two_numbers }.keys

    init {
        val all = LinkedHashSet<PostcodePattern>()
        for ((_, c) in countries.toSortedMap()) {
            c.postcodes.mapTo(all, PostcodePattern::of)
            c.glued.mapTo(glued, ::fold)
            c.blocks.mapTo(blocks, ::fold)
            for (l in c.letters) {
                if (' ' in l) letters.getOrPut(fold(l.substringBefore(' '))) { ArrayList() } += fold(l.substringAfter(' '))
            }
            val own = c.omit.map(::fold)
            omit += own
            for (group in c.kinds + c.same) {
                val words = group.split(' ').map(::fold)
                if (words.any { it in own }) omit += words
                if (words.size > 1) for (w in words) {
                    val others = same.getOrPut(w) { ArrayList() }
                    for (o in words) if (o != w && o !in others) others += o
                }
            }
        }
        // the longest first: "9999 aa" before "9999"
        patterns = all.sortedByDescending { it.parts.size }
    }

    /** Houses there have two numbers, "1234/12", and either is used alone (Czechia, Slovakia). */
    fun twoNumbers(country: String): Boolean = country in twoNumbers

    /** The languages spoken there, besides the local names' own. */
    fun languages(country: String): List<String> = countries[country]?.languages.orEmpty()

    /** The query without the country at its end, and that country's code. */
    private fun withoutCountry(q: QueryWords): Pair<QueryWords, String>? = (minOf(q.words.size - 1, 4) downTo 1).firstNotNullOfOrNull { n ->
        val at = q.words.size - n
        countryWords[q.words.drop(at).joinToString(" ")]?.let { q.take(at) to it }
    }

    /** "бл" of "бл. 62": part of the house number. */
    fun isBlock(w: String): Boolean = w in blocks

    /** Two ways to write one word: "bd" and "boulevard". */
    fun isSameWord(a: String, b: String): Boolean = same[a]?.contains(b) == true

    /** Whether a word only says that something is a street ("ulica", "Street"), and names may lack it. */
    fun isStreetWord(w: String): Boolean = w in omit

    /**
     * Which words are a street's own number: the 1974 of "1974. Sokak 22", 641 and 1 in "641/1 Sk.",
     * 4800 and a in "4800/A Sokak".
     */
    fun streetNumbers(q: QueryWords): BooleanArray {
        val out = BooleanArray(q.words.size)
        if (numbered.isEmpty()) return out
        fun part(i: Int, n: Int) = q.words.getOrNull(i)?.let { it.length == n && isDigits(it) } == true
        fun split(i: Int) = part(i, 3) && part(i + 1, 2) && q.seps[i + 1] == ' '
        fun house(i: Int) = isHnWord(q.words[i]) && q.words[i].length < 5 && !split(i) && !split(i - 1)
        for (i in 1 until q.words.size) {
            // ("SK" may be the country, "Hlavná 12, 811 01 SK": two letters only before a house number)
            val x = q.words[i]
            if (x !in numbered || (x.length <= 2 && (i + 1 until q.words.size).none(::house)) || q.seps[i] !in " .") continue
            var at = i - 1
            val letter = q.words[at].length == 1 && at > 0 && q.seps[at] in "/-" && digit(q.words[at - 1])
            if (!digit(q.words[at]) && !letter) continue
            out[at] = true
            while (at > 0 && q.seps[at] in "/-" && digit(q.words[at - 1])) out[--at] = true
        }
        return out
    }

    private fun digit(x: String) = x.firstOrNull()?.let { it in '0'..'9' } == true

    /** The postcodes among the words, as ranges of their indices. */
    fun postcodes(q: QueryWords): List<IntRange> {
        val out = ArrayList<IntRange>()
        val streets = streetNumbers(q)
        var i = 0
        while (i < q.words.size) {
            // ("13051 Sokak")
            if (streets[i]) {
                i++
                continue
            }
            val n = patterns.firstNotNullOfOrNull { p ->
                val n = p.matches(q, i)
                // "1234/12" is a house number
                val after = q.seps.getOrNull(i + n)
                val slash = q.seps[i] == '/' || after == '/' || (n > 1 && p.anyWord && after != null && after != ',')
                // three digits (Iceland, Faroe Islands) are a house number as well: a postcode
                // only behind one and before the town ("Laugavegur 1, 101 Reykjavík")
                val ok = !p.short || (q.words.subList(0, i).any(::isHnWord) && q.words.getOrNull(i + 1)?.let(::isLetters) == true)
                n.takeIf { it > 0 && !slash && ok }
            }
            if (n != null) out += i until i + n
            i += n ?: 1
        }
        return out
    }

    /**
     * The query in other words, for when nothing matched it as typed: what an address says
     * besides street, house number and town left out (the flat, "no.", "s/n"), abbreviations
     * written out and the other way round; then without the generic street words OSM's names
     * don't have; then with a street word written in one with the name before it. A country named
     * in a language its places aren't found in ("Almanya") is taken off and looked in last: it
     * may be the street's name ("Avda. de Francia").
     */
    fun rewrites(typed: QueryWords): List<Rewrite> {
        val out = ArrayList<Rewrite>()
        rewritesIn(typed, typed, null, out)
        withoutCountry(typed)?.let { (q, country) -> rewritesIn(typed, q, country, out) }
        return out
    }

    private fun rewritesIn(typed: QueryWords, q: QueryWords, country: String?, out: ArrayList<Rewrite>) {
        fun add(w: QueryWords, whole: Boolean, quarter: List<String> = emptyList(), postcode: String? = null) {
            val others = LinkedHashMap<String, List<String>>()
            for ((i, x) in w.words.withIndex()) {
                // (behind a town: not "AG Weser" or "Hauptstrasse 10 ge")
                val behind = if (i > 0 && isLetters(w.words[i - 1])) letters[x].orEmpty() else emptyList()
                val all = same[x].orEmpty() + behind
                if (all.isNotEmpty()) others.putIfAbsent(x, all)
            }
            val new = w.words != typed.words || others.isNotEmpty()
            if (new && out.none { it.query.words == w.words && it.country == country && it.whole == whole }) out += Rewrite(w, others, country, whole, quarter, postcode)
        }
        // "ul. Kutina 21/9", "Calle de Mercedes 16-14": a house of that number before number 21,
        // flat 9 (the postcode "31-000" is none)
        val pcs = postcodes(q)
        val pair = q.words.indices.any { i -> isNumberPair(q, i) && pcs.none { i in it } }
        for (whole in if (pair) listOf(true, false) else listOf(false)) {
            val plain = withoutExtras(q, whole)
            add(plain, whole)
            val short = plain.filter { plain.words[it] !in omit }.takeIf { hasName(it.words) }
            if (short != null) add(short, whole)
            val joined = QueryWords.Builder()
            for ((i, w) in plain.words.withIndex()) {
                if (i > 0 && isLetters(plain.words[i - 1]) && plain.seps[i] == ' ' && w in glued) {
                    joined.joinLast(w)
                } else {
                    joined.appendFrom(plain, i)
                }
            }
            add(joined.build(), whole)
            withoutQuarter(plain)?.let { (rest, quarter) -> add(rest, whole, quarter) }
            for (w in listOfNotNull(plain, short)) withoutTown(w)?.let { (rest, postcode) -> add(rest, whole, postcode = postcode) }
        }
    }

    /** "Fener Mah. Lara Cad. 5": the address without its quarter, and the quarter's name. */
    private fun withoutQuarter(q: QueryWords): Pair<QueryWords, List<String>>? {
        val end = (1 until q.words.size).firstOrNull { q.words[it] in quarters } ?: return null
        var at = end
        while (at > 0 && end - at < 4 && (at == end || q.seps[at] != ',') && !digit(q.words[at - 1])) at--
        // ("19 Mayıs Mah. …" begins with a number, "Lara Cad. 5 Fener Mah." doesn't)
        if (at == 1 && digit(q.words[0]) && q.seps[1] != ',') at = 0
        val rest = q.filter { it !in at..end }
        return if (at < end && rest.words.isNotEmpty()) rest to q.words.subList(at, end) else null
    }

    /**
     * "Hospitaalstraat 31, 9940 Sleidinge": the address without its town, and the postcode. The
     * post's town is often a village that the map only knows as part of a municipality.
     */
    private fun withoutTown(q: QueryWords): Pair<QueryWords, String>? {
        val pc = postcodes(q).lastOrNull() ?: return null
        val size = q.words.size
        // behind the postcode, up to a comma or a number ("9940 Sleidinge, Hospitaalstraat 31")
        val behind = pc.last + 1 until ((pc.last + 1 until size).firstOrNull { q.seps[it] == ',' || digit(q.words[it]) } ?: size)
        // or before it, from the comma behind the house number, or right behind that if the street
        // is before it ("31 High Street, Sleidinge 9940", "Hospitaalstraat 31 Sleidinge 9940")
        val town = if (behind.isEmpty()) {
            val number = (0 until pc.first).lastOrNull { digit(q.words[it]) } ?: return null
            val between = number + 1 until pc.first
            val comma = between.firstOrNull { q.seps[it] == ',' }
            // (the "a" of "31 a" is the number's)
            val word = between.firstOrNull { q.words[it].codePointCount(0, q.words[it].length) > 1 }.takeIf { number > 0 }
            (comma ?: word ?: return null) until pc.first
        } else {
            behind
        }
        val street = q.filter { it !in town && it !in pc }.words
        if (town.isEmpty() || street.none(::isHnWord) || !hasName(street)) return null
        return q.filter { it !in town } to q.words.slice(pc).joinToString("")
    }

    /**
     * Without what an address says besides street, house number, postcode and town; with
     * [whole], "12/3" stays the house's number.
     */
    private fun withoutExtras(q: QueryWords, whole: Boolean): QueryWords {
        // abbreviations split at a dot, dash or slash in one: "P.za", "b-dul", "s/n"
        val joined = QueryWords.Builder()
        for ((i, x) in q.words.withIndex()) {
            val one = if (q.seps[i] in "./-") joined.words.lastOrNull()?.plus(x) else null
            if (one != null && (one == "sn" || one in NUMBER_WORDS || one in same)) {
                joined.joinLast(x)
            } else {
                joined.appendFrom(q, i)
            }
        }
        val w = joined.build()
        val words = w.words
        val seps = w.seps
        val pcs = postcodes(w)
        val streets = streetNumbers(w)
        fun inPc(i: Int) = pcs.any { i in it }
        val keep = BooleanArray(words.size) { true }
        var flat = false
        var i = 0
        while (i < words.size) {
            val x = words[i]
            val next = words.getOrNull(i + 1)
            val numberNext = next != null && digit(next) && !inPc(i + 1)
            if (inPc(i) || streets[i]) {
                // (never a flat's number, and nothing behind a street's is one)
            } else if ((x == "sn" && "sn" !in q.words) || x == "snc" || (i > 0 && flats.any { PostcodePattern.partMatches(it, x) })) {
                keep[i] = false
            } else if (x in UNIT_WORDS && numberNext) {
                keep[i] = false
                keep[i + 1] = false
                i++
            } else if (x in NUMBER_WORDS && i > 0 && (numberNext || (next != null && isBlock(next)))) {
                keep[i] = false
            } else if (whole && isNumberPair(w, i + 1)) {
                // (what is behind the number's second half)
            } else if (isHnWord(x) && i > 0 && !flat) {
                // the floor and door behind it: "12, 2. tv", "1, 3º B", "5 m. 3"
                val end = (i + 1 until words.size).firstOrNull { j ->
                    val y = words[j]
                    inPc(j) || y.codePointCount(0, y.length) > 3 || (seps[j] == ',' && !digit(y))
                } ?: words.size
                // (none behind the 17 of "Rua 17 de Setembro 2, 1º Esq.")
                flat = (i + 1 until end).any { digit(words[it]) }
                if (flat) {
                    // ("27/D Kat:2": the letter belongs to the number)
                    val letter = words[i + 1].length == 1 && !digit(words[i + 1]) && seps[i + 1] in "/-"
                    keep.fill(false, if (letter) i + 2 else i + 1, end)
                    i = end - 1
                }
            }
            i++
        }
        return w.filter { keep[it] }
    }

    companion object {
        /** The postcodes of the regions whose index has no `address_rules` (built before them). */
        val BEFORE = AddressRules(mapOf("" to CountryRules(postcodes = listOf("9999 aa", "9999", "99999"))))

        private val json = Json { ignoreUnknownKeys = true }

        fun parse(rows: String?, countryWords: String? = null): AddressRules = if (rows == null) {
            BEFORE
        } else {
            AddressRules(json.decodeFromString(rows), countryWords?.let { json.decodeFromString(it) } ?: emptyMap())
        }
    }
}
