package org.openwebmap.app.core.offline.search

import kotlin.math.abs
import kotlin.math.asinh
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/*
 * Port of engine/crates/owm-search/src/search.rs (forward search and reverse geocoding) onto a region
 * search index. The scoring is the server's line by line; what differs is where candidates
 * come from: the server reads the first k matches of tantivy queries (globally and in the map
 * cells around the location bias), the phone intersects the index's word, prefix and cell
 * lists and takes the same first k of each (ids are importance ranks in both).
 */

/** Ordered like the server's Target: documents before house numbers, then by id. */
data class Target(val doc: Int, val hn: Int = -1) : Comparable<Target> {
    val isHn: Boolean get() = hn >= 0
    override fun compareTo(other: Target): Int = compareValuesBy(this, other, { it.isHn }, { it.doc }, { it.hn })
}

class Hit(
    val target: Target,
    var score: Double,
    val lon: Double,
    val lat: Double,
    /** taken off too when another region has a place called what was typed (`Pending.calledNear`) */
    val ifCalled: Double = 0.0,
)

/** Places that may be meant though the word is one for a kind of place, if they are well known (search.rs `other_kind`). */
private val LARGE_PLACES = setOf("city", "town", "county", "state", "region", "country", "island")

enum class TagKind { INCLUDE, EXCLUDE, EXCLUDE_VALUE }

/** Photon's osm_tag filter: "key", "key:value", ":value", "!key", "key:!value", "!key:value" */
class TagFilter(val kind: TagKind, val key: String?, val value: String?) {
    fun matches(k: String, v: String): Boolean {
        val km = key == null || key == k
        return when (kind) {
            TagKind.EXCLUDE_VALUE -> km && value != v
            else -> km && (value == null || value == v)
        }
    }

    companion object {
        fun parse(s: String): TagFilter? {
            val parts = s.split(':')
            fun nonEmpty(x: String) = x.ifEmpty { null }
            return when (parts.size) {
                2 -> {
                    val (k, v) = parts
                    val ek = k.startsWith('!')
                    val ev = v.startsWith('!')
                    val key = nonEmpty(k.trimStart('!').trim())
                    val value = nonEmpty(v.trimStart('!').trim()) ?: return null
                    val kind = when {
                        key != null && !ek && ev -> TagKind.EXCLUDE_VALUE
                        ek || ev -> TagKind.EXCLUDE
                        else -> TagKind.INCLUDE
                    }
                    TagFilter(kind, key, value)
                }
                1 -> {
                    val k = parts[0]
                    val ex = k.startsWith('!')
                    val key = nonEmpty(k.trimStart('!')) ?: return null
                    TagFilter(if (ex) TagKind.EXCLUDE else TagKind.INCLUDE, key, null)
                }
                else -> null
            }
        }
    }
}

/** OsmTagFilter: any of the include filters, none of the exclude filters. */
fun tagsPass(filters: List<TagFilter>, k: String, v: String): Boolean {
    var hasInclude = false
    var included = false
    for (f in filters) {
        if (f.kind == TagKind.EXCLUDE) {
            if (f.matches(k, v)) return false
        } else {
            hasInclude = true
            included = included || f.matches(k, v)
        }
    }
    return !hasInclude || included
}

/**
 * Our addition to Photon's API (search.rs `ExtraFilter`), for "pizza near me":
 * `osm_extra=cuisine:pizza,italian` passes places whose extra tag (an OSM `;` list) has one of
 * the values; `|` separates alternatives (`diet:vegan:yes,only|cuisine:vegan`). The key is
 * everything before the last `:` (`diet:vegan`). Several `osm_extra` parameters all apply.
 */
class ExtraFilter(val alternatives: List<Pair<String, List<String>>>) {
    fun passes(extra: Map<String, String>): Boolean = alternatives.any { (key, values) ->
        extra[key]?.split(';')?.any { it.trim().lowercase() in values } == true
    }

    companion object {
        fun parse(s: String): ExtraFilter? = ExtraFilter(
            s.split('|').map { alt ->
                val i = alt.lastIndexOf(':')
                if (i < 0) return null
                val key = alt.substring(0, i).trim()
                val values = alt.substring(i + 1).split(',').map { it.trim().lowercase() }.filter { it.isNotEmpty() }
                if (key.isEmpty() || values.isEmpty()) return null
                key to values
            },
        )
    }
}

class SearchParams(
    val q: String,
    val bias: Pair<Double, Double>? = null,
    val zoom: Int = 12,
    val scale: Double = 0.4,
    val limit: Int = 15,
    val lang: String = "default",
    val tags: List<TagFilter> = emptyList(),
    /** min lon, min lat, max lon, max lat */
    val bbox: DoubleArray? = null,
    val layers: List<String> = emptyList(),
    val dedupe: Boolean = true,
    /** the country at the map's centre ("de"), if known (search.rs `country_at`) */
    val home: String? = null,
)

/**
 * Whether an airport's codes ("FRA", "EDDF", names of their own kind) count as its names: for a
 * query in capitals or a tag-filtered one (the app's airport lookup, `aeroway:aerodrome`). In small letters "ber" and
 * "ams" are the start of "Berlin" and "Amsterdam", which an exact code match would beat.
 * search.rs `airport_codes_count`.
 */
fun airportCodesCount(p: SearchParams): Boolean {
    val q = p.q.trim()
    return p.tags.any { it.kind != TagKind.EXCLUDE } ||
        (q.length in 3..4 && q.all { it in 'A'..'Z' || it in '0'..'9' } && q.any { it in 'A'..'Z' })
}

class ReverseParams(
    val lon: Double,
    val lat: Double,
    val radius: Double,
    val limit: Int,
    val tags: List<TagFilter> = emptyList(),
    val layers: List<String> = emptyList(),
    val extra: List<ExtraFilter> = emptyList(),
)

fun distKm(lon1: Double, lat1: Double, lon2: Double, lat2: Double): Double {
    val p1 = Math.toRadians(lat1)
    val p2 = Math.toRadians(lat2)
    val dlat = Math.toRadians(lat2 - lat1) / 2.0
    val dlon = Math.toRadians(lon2 - lon1) / 2.0
    val a = sin(dlat).pow(2) + cos(p1) * cos(p2) * sin(dlon).pow(2)
    return 2.0 * 6371.0 * atan2(sqrt(a), sqrt(1.0 - a))
}

/** Photon's location bias (OpenSearchResult.adjustScoreByLocationBias). */
class Bias(val lon: Double, val lat: Double, zoom: Int, scale: Double) {
    val radius = 2.2.pow(18 - zoom) * 0.1
    private val negDecay = ln(0.5) / max(radius * (zoom - 3), 8.0)
    private val weight = 1.0 - scale

    fun score(lon: Double, lat: Double): Double {
        val d = distKm(this.lon, this.lat, lon, lat)
        return if (d < radius) (1.0 - 0.1 * d / radius) * weight else 0.9 * exp((d - radius) * negDecay) * weight
    }

    /** For the candidate selection: 1 within the radius, falling slightly inside it too. */
    fun decay(lon: Double, lat: Double): Double {
        val d = distKm(this.lon, this.lat, lon, lat)
        return if (d <= radius) 1.0 - 0.1 * d / radius else 0.9 * exp((d - radius) * negDecay)
    }
}

fun localized(names: Map<String, String>, lang: String, precedence: Boolean): String? {
    names[lang]?.let { return it }
    names["default"]?.let { return it }
    if (precedence) for (k in listOf("housename", "int", "loc", "reg", "alt", "old")) names[k]?.let { return it }
    return null
}

/** Web-mercator tile of a point (store.rs `tile`). */
fun tile(lon: Double, lat: Double, z: Int): Pair<Int, Int> = tileXY(lon, lat, z) { x, y -> x to y }

/** Let the region cache pack a candidate's tile without a Pair or boxed integers. */
internal inline fun <T> tileXY(lon: Double, lat: Double, z: Int, result: (Int, Int) -> T): T {
    val n = (1L shl z).toDouble()
    val la = lat.coerceIn(-85.0511, 85.0511)
    val x = floor((lon + 180.0) / 360.0 * n).coerceIn(0.0, n - 1.0)
    val y = floor((1.0 - asinh(tan(Math.toRadians(la))) / Math.PI) / 2.0 * n).coerceIn(0.0, n - 1.0)
    return result(x.toInt(), y.toInt())
}

const val REV_ZOOM = 16

fun revCell(x: Int, y: Int): Long = (x.toLong() shl REV_ZOOM) or y.toLong()

/** A house-number-looking word: digits with up to 3 letters ("12", "12a", "3bis"). */
internal fun isHnWord(w: String): Boolean {
    val digits = w.takeWhile { it in '0'..'9' }.length
    val letters = w.codePointCount(0, w.length) - digits
    return digits in 1..5 && w.substring(digits).codePoints().allMatch { Character.isAlphabetic(it) } &&
        letters <= 3 && !(digits == 4 && letters == 2)
}

/**
 * The house number word `next` can end a range of numbers that starts with `w` ("8a" "8c",
 * "12" "14a", "5a" "c"), one with letters: two numbers without are read like "15-17".
 * (search.rs `hn_range_end`)
 */
internal fun hnRangeEnd(w: String, next: String): Boolean {
    fun letters(s: String) = s.codePoints().anyMatch { Character.isAlphabetic(it) }
    val digits = next.takeWhile { it in '0'..'9' }.length
    val number = isHnWord(next) && digits in 1..3 && (letters(w) || letters(next))
    val letter = letters(w) && next.codePointCount(0, next.length) == 1 && letters(next)
    return number || letter
}

/** The point lies in the extent ([min lon, max lat, max lon, min lat]) grown by ~200 m. */
internal fun nearExtent(e: DoubleArray?, lon: Double, lat: Double): Boolean {
    if (e == null) return false
    val g = 0.002
    val gx = g / max(cos(Math.toRadians(lat)), 0.1)
    return lon >= e[0] - gx && lon <= e[2] + gx && lat >= e[3] - g && lat <= e[1] + g
}

/** A word that can be added to a house number with a dash: "zw", "h58", "gb35". (search.rs `is_addition`) */
internal fun isAddition(w: String): Boolean {
    val letters = w.takeWhile { it in 'a'..'z' }.length
    return letters > 0 && w.length in 2..5 && w.drop(letters).all { it in '0'..'9' }
}

/** A house number read with an addition ("13-zw"). (search.rs `has_addition`) */
private fun hasAddition(hn: String): Boolean = '-' in hn && isAddition(hn.substringAfter('-'))

/** A normalized house number as its number and letters ("8a": 8 to "a"), if it is one. (search.rs `hn_number`) */
internal fun hnNumber(s: String): Pair<Int, String>? {
    val digits = s.takeWhile { it in '0'..'9' }.length
    val letters = s.substring(digits)
    if (digits !in 1..5 || !letters.codePoints().allMatch { Character.isAlphabetic(it) }) return null
    return s.substring(0, digits).toInt() to letters
}

private fun compareHn(a: Pair<Int, String>, b: Pair<Int, String>): Int =
    if (a.first != b.first) a.first.compareTo(b.first) else compareBytes(a.second, b.second)

/**
 * Whether the house number `range` (normalized: "8a-8c", "12-16", "5a-c") is a range of numbers
 * that covers the house number `want` (normalized, one number). It covers its ends and what lies
 * between: the letters ("8a-8c": 8b, and the house at 8) and the numbers, of the ends' side
 * of the street when both are numbers of one side ("12-16": 14, not 13, which is across the
 * street). More than 20 numbers are a block, not one house's address. "30/31" and "12/14" are one
 * house on two plots, as Poland writes it, and cover both. ("12/3" and "14/1" are a flat and a second
 * house at that number; a flat "3/4" is next to number 4.) (search.rs `hn_range_covers`)
 */
internal fun hnRangeCovers(range: String, want: String): Boolean {
    val slash = range.indexOf('/')
    if (slash >= 0) {
        val (a, b) = range.substring(0, slash) to range.substring(slash + 1)
        val lo = hnNumber(a)?.takeIf { it.second.isEmpty() }?.first ?: return false
        val hi = hnNumber(b)?.takeIf { it.second.isEmpty() }?.first ?: return false
        return hi in lo + 1..lo + 2 && (want == a || want == b)
    }
    val dash = range.indexOf('-')
    if (dash < 0) return false
    val a = range.substring(0, dash)
    val b = range.substring(dash + 1)
    val lo = hnNumber(a) ?: return false
    val w = hnNumber(want) ?: return false
    // "5a-c": the end is another letter of the same number
    val hi = if (lo.second.isNotEmpty() && b.codePointCount(0, b.length) == 1 && b.codePoints().allMatch { Character.isAlphabetic(it) }) {
        lo.first to b
    } else {
        hnNumber(b) ?: return false
    }
    if (compareHn(hi, lo) <= 0 || hi.first - lo.first > 20) return false
    val oneSide = lo.second.isEmpty() && hi.second.isEmpty() && lo.first % 2 == hi.first % 2
    if (oneSide && w.first % 2 != lo.first % 2) return false
    // a number without letters is the house at that number ("8" in "8a-8c")
    return if (w.second.isEmpty()) w.first in lo.first..hi.first else compareHn(lo, w) <= 0 && compareHn(w, hi) <= 0
}

/** The preference of a house with two numbers, "1234/12", for one of them: the street's own (12) first. (search.rs `hn_one_of_two`) */
internal fun hnOneOfTwo(hn: String, want: String): Int? {
    val slash = hn.indexOf('/')
    return when {
        slash < 0 -> null
        hn.substring(slash + 1) == want -> 0
        hn.substring(0, slash) == want -> 1
        else -> null
    }
}

/** The readings of a rewrite whose "35/5" is one house's number: none of 35 or 5 alone, nor of the 3 in "3 Maja 35/5". */
internal fun wholeReadings(q: QueryWords, rules: AddressRules): List<Triple<Int, String, List<String>>> =
    hnReadings(q, rules).filter { (i, hn, _) -> !isNumberPair(q, i) && isNumberPair(q, i + 1) && ('/' in hn || '-' in hn) }

/**
 * Ways to read a query with house numbers: (index of the number word, the number, the other
 * words). [rules]: the postcodes and house numbers of the region's countries. (search.rs `hn_readings`)
 */
internal fun hnReadings(q: QueryWords, rules: AddressRules): List<Triple<Int, String, List<String>>> {
    val words = q.words
    val out = ArrayList<Triple<Int, String, List<String>>>()
    if (words.size < 2) return out
    val postcodes = rules.postcodes(q)
    fun inPostcode(i: Int) = postcodes.any { i in it }
    // "110 00" and "SW1A 2AA" have words that look like house numbers. They are none when
    // another word is one (a postcode in one word, "10115", may be: "Rue du 9 mai 1944").
    fun partOfPostcode(i: Int) = postcodes.any { it.first != it.last && i in it }
    val streets = rules.streetNumbers(q)
    val otherNumber = words.indices.any { isHnWord(q.numberWords[it]) && !inPostcode(it) && !streets[it] }
    // readings of "18/2" and "15-17" don't count towards the limit below ("Straße 7 12 13059 Berlin"),
    // nor do those without the postcode-looking words ("Allée de la Jeunesse Sacrifiée 1940-1945 22A")
    var uncounted = 0
    for ((i, w) in q.numberWords.withIndex()) {
        // (a street's own number, "1974. Sokak 22": read as a house number it finds every street
        // with a 22 in its name)
        if (!isHnWord(w) || streets[i] || (otherNumber && partOfPostcode(i))) continue
        val digits = isDigits(w)
        val next = q.numberWords.getOrNull(i + 1)?.takeIf { !partOfPostcode(i + 1) || !otherNumber }
        val variants = ArrayList<Pair<String, IntRange>>()
        // "бл. 62": the block is part of the number
        if (i > 0 && rules.isBlock(words[i - 1])) variants += "${words[i - 1]}.$w" to i - 1..i
        if (next != null) {
            val sep = q.seps[i + 1]
            if (digits && next.codePointCount(0, next.length) == 1 && isLetters(next)) {
                // Latvia's "49 k-2", a block of number 49
                val block = q.numberWords.getOrNull(i + 2)?.takeIf { q.seps[i + 2] == '-' && isHnWord(it) }
                if (block != null) variants += "$w$next-$block" to i..i + 2
                // "12 a" (both readings: in "69 's-Gravenzande" the "s" belongs to the place)
                variants += "$w$next" to i..i + 1
                // Hungary's "84/B", Portugal's "117-A"
                if (sep != ' ') {
                    variants += "$w/$next" to i..i + 1
                    variants += "$w-$next" to i..i + 1
                }
            } else if (digits && next in NUMBER_SUFFIXES) {
                variants += "$w$next" to i..i + 1
            }
            // "18/2", "15-17": split at the slash or dash, OSM writes the number in one
            if (digits && next.length in 1..3 && isDigits(next)) {
                variants += "$w/$next" to i..i + 1
                variants += "$w-$next" to i..i + 1
            } else {
                // Estonia's "19h/5"
                if (sep == '/' && isHnWord(next)) variants += "$w/$next" to i..i + 1
                // ranges with letters: "8A-8C", "12-14a", "5a-c"
                if (hnRangeEnd(w, next)) variants += "$w-$next" to i..i + 1
            }
            // the Netherlands' additions: "13-ZW", "5a-H58", "580-GB35"
            if (sep == '-' && isAddition(next)) variants += "$w-$next" to i..i + 1
            // "12/3": number 12, flat 3, where no house has the number "12/3"
            if (sep == '/' && isHnWord(next)) {
                var last = i + 1
                while (last + 1 < words.size && q.seps[last + 1] == '/') last++
                variants += w to i..last
            }
        }
        variants += w to i..i
        for ((hn, skip) in variants) {
            val rest = words.filterIndexed { j, _ -> j !in skip }
            if (rest.all(::isDigits)) continue
            // the same without postcode-looking words ("Damrak 1, 1012 LG Amsterdam")
            val noPc = words.filterIndexed { j, _ -> j !in skip && !inPostcode(j) }
            out += Triple(skip.first, hn, rest)
            if (noPc.size != rest.size && noPc.isNotEmpty()) {
                out += Triple(skip.first, hn, noPc)
                uncounted++
            }
            val joined = skip.first != skip.last && ('/' in hn || '-' in hn || '.' in hn || hn == w)
            if (joined) uncounted++
        }
        if (out.size - uncounted >= 4) break
    }
    return out
}

/**
 * Street words that German writes apart after a place's adjective ("Rastatter Straße",
 * "Berliner Platz", "Frankfurter Allee"), folded.
 */
private val STREET_WORDS = listOf("strasse", "weg", "platz", "allee", "ring", "damm", "gasse", "ufer", "chaussee", "landstrasse", "heerstrasse")

/**
 * The query with each street name typed as one word ("rastatterstrasse") written apart
 * ("rastatter strasse"), and for each such word the phrases of which one must be in a name
 * padded with spaces, or null if it has no such word. A complete word is whole words
 * (" rastatter strasse "; abbreviated " rastatter str " or " rastatter strasse "), the word
 * being typed a prefix (" rastatter str"). Such a word is a stem of at least four letters
 * ending in "-er" followed by a street word. The word still being typed (the last one, with
 * `lastPartial`) may end in the start of one: its abbreviation ("str", "landstr") or at least four
 * letters ("berlinerplat"). A
 * complete word must end in the whole street word, or in its abbreviation when `abbreviated`
 * (nothing matched well near the map as typed): "daimlerstr 6" is "Daimlerstraße 6", not
 * "Gottlieb-Daimler-Straße 6", and "amsterdam" no "amster dam". At most MAX_QUERY_WORDS words.
 * (search.rs `split_street_words`)
 */
internal fun splitStreetWords(query: QueryWords, lastPartial: Boolean, abbreviated: Boolean): Pair<QueryWords, List<List<String>>>? {
    val words = query.words
    // "strasse" written "str"
    fun abbr(rest: String) = STREET_WORDS.any { it.removeSuffix("asse") != it && it.removeSuffix("asse") == rest }
    fun splitOne(w: String, typing: Boolean): Pair<String, String>? {
        val cps = w.codePoints().toArray()
        // the longest street word first: "bremerheerstrasse" is "bremer" + "heerstrasse"
        for (i in 4..cps.size - 3) {
            val stem = String(cps, 0, i)
            val rest = String(cps, i, cps.size - i)
            val street = rest in STREET_WORDS ||
                (typing && (abbr(rest) || (rest.length >= 4 && STREET_WORDS.any { it.startsWith(rest) }))) ||
                (abbreviated && abbr(rest))
            if (stem.endsWith("er") && stem.codePoints().allMatch { Character.isAlphabetic(it) } && street) return stem to rest
        }
        return null
    }
    val out = QueryWords.Builder()
    val phrases = ArrayList<List<String>>()
    for ((i, w) in words.withIndex()) {
        val room = out.words.size + (words.size - i) < MAX_QUERY_WORDS
        val typing = lastPartial && i + 1 == words.size
        val split = if (room) splitOne(w, typing) else null
        if (split != null) {
            val (stem, rest) = split
            phrases += when {
                typing -> listOf(" $stem $rest")
                abbr(rest) -> listOf(" $stem $rest ", " $stem ${rest}asse ")
                else -> listOf(" $stem $rest ")
            }
            out.append(stem, query.seps[i])
            out.append(rest, ' ')
        } else {
            out.appendFrom(query, i)
        }
    }
    return if (phrases.isNotEmpty()) out.build() to phrases else null
}

/** Photon's (OpenSearch's) fuzziness "AUTO": 0 edits up to 2 characters, 1 up to 6, else 2. */
internal fun autoDistance(w: String): Int = when (w.codePointCount(0, w.length)) {
    in 0..2 -> 0
    in 3..6 -> 1
    else -> 2
}

/** Scoring weights (search.rs `Weights::default`). */
internal object W {
    const val SEL_TEXT = 1.0
    const val SEL_RERANK = 4.0
    const val SEL_FACTOR = 30.0
    const val SHORT = 0.4
    const val EXT = 1.5
    const val TEXT = 0.2
    const val TEXT_IDF = 0.6
    const val ADDR = 0.25
    const val HN_IMP = 0.0
    const val FUZZY = 0.5
    /**
     * reranker score of a query that is the default name where the request language names the
     * place otherwise: as exact, only a tie goes to the name in the request language (search.rs)
     */
    const val LOCAL_EXACT = 0.999
    /**
     * reranker score of a query that is a former name (old_name): as a current name that starts
     * with it, below 0.95, so without the bonuses of an exact name (search.rs)
     */
    const val OLD_EXACT = 0.9
    /**
     * reranker score of a query that is a short name of a few letters (short_name) typed in small
     * letters: as a name that starts with it. In capitals, and longer ("kadewe"): as an exact
     * name (search.rs)
     */
    const val SHORT_START = 0.8
    const val SPLIT = 0.2
    /** what a house loses for each letter to correct in its address (`slips`) */
    const val SLIP = 0.1
    const val POSTCODE = 0.35
    /**
     * what a place in another country than the map's centre loses of its location score, in full
     * from 100 km on; the second one when the position only says the country (search.rs)
     */
    const val ABROAD = 0.3
    const val ABROAD_WEAK = 0.25
    /** what a short name typed in full loses this far away, while the word may go on (search.rs) */
    const val FAR_TYPED = 0.5
    const val FAR_KM = 600.0
    /** … or this far for what is in every town: a doctor, an office, a street (search.rs) */
    const val FAR_SPOT_KM = 30.0
    /** … also for a village whose name only begins with what a shop or a doctor this near is called (search.rs) */
    const val CALLED_KM = 75.0
    /** the word for a kind of place asks for one around the map: this much less with each e-fold of the distance, from KIND_KM on (search.rs) */
    const val FAR_KIND = 0.7
    const val KIND_KM = 40.0
    /** … a town the word begins up to 1 less, in full this far beyond FAR_SPOT_KM (search.rs) */
    const val KIND_BY = 300.0
    /** … and this part of its importance for what every town has (search.rs) */
    const val KIND_IMP = 0.3

    /** … and what isn't tagged as one of the kind this much less, a mere building=yes SOME_BUILDING */
    const val OTHER_KIND = 1.2
    const val SOME_BUILDING = 0.6
    /** … but not a town of exactly that name at home (Çeşme, "fountain") this important, asked for anywhere (search.rs) */
    const val KIND_TOWN = 0.4
    /** none of these for places (of a kind asked for: towns) this important, in part from KNOWN to KNOWN_BY above it */
    const val KNOWN = 0.45
    const val KNOWN_BY = 0.15
    /** so many places of exactly that name are always ranked, the best known ones (search.rs) */
    const val BEST_KNOWN = 2
    const val KNOWN_FROM = 0.5
    /** a town before the area of its name if it is at most this much less important, a village half (search.rs) */
    const val TOWN_FIRST = 0.2
    /** matches around the map to find before the search stops widening the area (search.rs) */
    const val NEAR_WANTED = 8
    val PRE = doubleArrayOf(0.0, 3.0, 6.0, 10.0)
    const val PRE_N = 8
    const val K_GLOBAL = 60
    const val K_LOCAL = 60
    const val FUZZY_ON = 3
    const val SEL_START = 6.0
    const val RESERVE = 2
    const val EXT_SHORT = 1.0
    const val SHORT_LEN = 4
    const val SEL_EXACT = 6.0
    const val TEXT_EXACT = 0.2
    const val SHORT_FINAL = 0.0
    const val CITY = 0.15
    const val SEL_CITY = 4.0
    /** only the municipality around its village */
    const val CITY_AROUND = 0.05
    const val SEL_CITY_AROUND = 3.0
    const val STREET_GROUP = 0.4
    const val IMP_PREFIX = 0.25
    const val PREFIX_LEN = 8
    const val DUPES = 1.0
    /** a match this good anywhere: no typo search (search.rs `strong`) */
    const val STRONG = 0.5
    const val STRONG_NEAR = 0.3
}

/** Cell levels (store.rs CELL_LEVELS). */
private val CELL_LEVELS = intArrayOf(4, 7, 10, 12, 14)

/** A block of map cells of one level (inclusive tile ranges): a document is in it when its point is. */
internal data class Block(val z: Int, val x0: Int, val x1: Int, val y0: Int, val y1: Int)

/** Wider cell blocks (level, radius in cells) tried in turn for a common name. */
private val WIDER_CELLS = listOf(12 to 2, 10 to 1, 10 to 2, 10 to 4, 7 to 1)

private val GEOGRAPHIC = setOf(
    "place", "boundary", "natural", "water", "waterway", "mountain_pass", "railway", "aeroway", "tourism", "historic",
    "man_made",
)

/** 0 up to `from`, 1 from `from + over` on, linear between. */
private fun ramp(x: Double, from: Double, over: Double): Double = ((x - from) / over).coerceIn(0.0, 1.0)

const val MAX_QUERY_CHARS = 200
const val MAX_QUERY_WORDS = 20
const val MAX_RADIUS_KM = 50.0

/** How far a house may be from the village typed with it (`nearVillage`). */
private const val VILLAGE_KM = 10.0

/** Villages of one name that are looked at: the best known, and as many of the map's country and around the map. */
private const val VILLAGES = 8
private val PLACES = setOf("city", "district", "locality")
private const val KNOWN_SIGHT = 0.3
private val POINTS = setOf("house", "other")

private enum class Match { NONE, NAME_WORD, NAME_PREFIX, CTX_WORD, CTX_PREFIX, NAME_FUZZY1, NAME_FUZZY2, CTX_FUZZY1, CTX_FUZZY2 }

/** Per candidate: the best query that found it (3 whole name words … 0 only as a street with numbers). */
private class Found(
    var rank: Int,
    var hn: Boolean,
    /**
     * a street found only without the word after the number's dash ("Hauptstraße 5-Köln", in Bonn): it
     * fits only if it has a house "5-Köln"
     */
    var joined: Boolean = false,
    /** A whole name and its exact town, in other words. */
    val sight: Boolean = false,
)

class OfflineSearch(val index: RegionIndex) {
    private val nDocs = index.docs

    /** Where a search spent its time, for measurements. */
    var trace: ((String) -> Unit)? = null

    // ---- cells ---------------------------------------------------------------------------------

    /** The (2r+1)² cells around a point at a level (search.rs cells_around_n). */
    private fun cellsAroundN(lon: Double, lat: Double, level: Int, r: Int): Block {
        val (x, y) = tile(lon, lat, level)
        val last = (1 shl level) - 1
        return Block(level, max(x - r, 0), min(x + r, last), max(y - r, 0), min(y + r, last))
    }

    private fun inBlock(id: Int, b: Block): Boolean {
        val t = index.tile16(id)
        val shift = REV_ZOOM - b.z
        val x = (t ushr 16) ushr shift
        val y = (t and 0xFFFF) ushr shift
        return x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1
    }

    /** The first `k` of the ascending `ids` in the block (the server's first k of a query with cells). */
    private fun firstIn(ids: IntArray, b: Block, k: Int): IntArray {
        val out = IntList(min(k, 64))
        for (id in ids) {
            if (out.size >= k) break
            if (inBlock(id, b)) out.add(id)
        }
        return out.toArray()
    }

    /** Cell levels for local candidates (search.rs local_levels). */
    private fun localLevels(lat: Double, zoom: Int): List<Int> {
        val radius = 2.2.pow(18 - zoom) * 0.1
        fun size(z: Int) = 40075.0 * cos(Math.toRadians(lat)) / (1L shl z).toDouble()
        val levels = CELL_LEVELS.reversed()
        val fine = levels.firstOrNull { size(it) >= radius * 0.5 } ?: CELL_LEVELS[0]
        val out = arrayListOf(fine)
        CELL_LEVELS.reversed().firstOrNull { it < fine }?.let { out += it }
        for (z in intArrayOf(14, 12, 10)) if (z > fine) out += z
        return out
    }


    // ---- candidate sets ------------------------------------------------------------------------

    /** Per search: the id sets of each word, computed once. */
    private inner class Sets(private val same: SameWords = emptyMap()) {
        private val prefix = HashMap<String, IntArray>()
        private val whole = HashMap<String, IntArray>()
        private val ctxPrefix = HashMap<String, IntArray>()
        private val nameOrCtx = HashMap<String, IntArray>()

        fun namePrefix(w: String): IntArray = prefix.getOrPut(w) { index.namePrefix(prefixTerm(w)) }
        fun nameWord(w: String): IntArray = whole.getOrPut(w) { index.nameWord(w) }
        /** The word, or another way to write it (as a whole word), in the name. */
        fun namePrefixOrSame(w: String): IntArray = orSame(w, namePrefix(w)) { listOf(nameWord(it)) }
        fun nameWordOrSame(w: String): IntArray = orSame(w, nameWord(w)) { listOf(nameWord(it)) }

        /** … in the name or the address. */
        fun nameOrCtxOrSame(w: String): IntArray = orSame(w, nameOrCtx(w)) { listOf(nameWord(it), index.ctxWord(it)) }

        private inline fun orSame(w: String, ids: IntArray, other: (String) -> List<IntArray>): IntArray {
            val others = same[w] ?: return ids
            return unionAll(listOf(ids) + others.flatMap(other))
        }

        fun ctx(w: String): IntArray = ctxPrefix.getOrPut(w) { index.ctxPrefix(prefixTerm(w)) }
        fun nameOrCtx(w: String): IntArray = nameOrCtx.getOrPut(w) { unionAll(listOf(namePrefix(w), ctx(w))) }

        private val similar = HashMap<Pair<String, Boolean>, IntArray>()
        private val nearName = HashMap<Pair<String, Boolean>, IntArray>()
        private val nearNameOrCtx = HashMap<String, IntArray>()

        private fun similar(w: String, typing: Boolean): IntArray =
            similar.getOrPut(w to typing) { similarWords(w, autoDistance(w), typing) }

        /** The word as typed in the name or the address, or with a typo in the name. */
        fun nearName(w: String, typing: Boolean): IntArray =
            nearName.getOrPut(w to typing) { unionAll(listOf(nameOrCtx(w), index.nameWords(similar(w, typing)))) }

        /** … or with a typo in the address too (a complete word). */
        fun nearNameOrCtx(w: String): IntArray = nearNameOrCtx.getOrPut(w) {
            unionAll(listOf(nearName(w, false), index.ctxWords(similarAddressWords(w, autoDistance(w), similar(w, false)))))
        }

        /** How many documents have an address word starting with `w` (without reading them all). */
        fun ctxCount(w: String): Int = ctxPrefix[w]?.size ?: index.ctxPrefixCount(prefixTerm(w))
    }

    /** Words longer than this match by their first characters (text.rs MAX_PREFIX). */
    private fun prefixTerm(w: String): String =
        if (w.codePointCount(0, w.length) > 20) w.substring(0, w.offsetByCodePoints(0, 20)) else w

    private fun intersectAll(lists: List<IntArray>): IntArray {
        if (lists.isEmpty()) return IntArray(0)
        val sorted = lists.sortedBy { it.size }
        var acc = sorted[0]
        for (i in 1 until sorted.size) {
            if (acc.isEmpty()) break
            acc = intersect(acc, sorted[i])
        }
        return acc
    }

    /**
     * Ids passing the request's filters. `hiddenToo`: streets asked for their houses, hidden ones too.
     * Whoever wants houses only (`layer=house`) needs their streets as candidates; `finish` leaves
     * these out. (search.rs `street_filter`)
     */
    private fun filtered(
        ids: IntArray,
        p: SearchParams,
        includes: List<TagFilter>,
        hiddenToo: Boolean,
        layers: List<String> = if (hiddenToo && "house" in p.layers) emptyList() else p.layers,
    ): IntArray {
        if (hiddenToo && includes.isEmpty() && layers.isEmpty()) return ids
        val kvs = if (includes.isEmpty()) null else includedKvs(includes)
        val out = IntList(ids.size)
        for (id in ids) {
            if (!hiddenToo && index.flags(id) and F_HIDDEN != 0) continue
            if (kvs != null && !kvs[index.kv(id)]) continue
            if (layers.isNotEmpty() && KINDS.getOrElse(index.kind(id)) { "other" } !in layers) continue
            out.add(id)
        }
        return out.toArray()
    }

    /**
     * The server's include filter in the query (any of the include terms; exclusions come later),
     * per key=value of the index: one look-up per document.
     */
    private fun includedKvs(includes: List<TagFilter>): BooleanArray = BooleanArray(index.kvKey.size) { kv ->
        val k = index.kvKey[kv]
        val v = index.kvValue[kv]
        includes.any { t ->
            when {
                t.key != null && t.value != null && t.kind == TagKind.INCLUDE -> t.key == k && t.value == v
                t.key != null -> t.key == k
                t.value != null -> t.value == v
                else -> false
            }
        }
    }


    private fun addFound(found: HashMap<Int, Found>, ids: IntArray, n: Int, rank: Int, hn: Boolean) {
        for (i in 0 until min(n, ids.size)) {
            val f = found.getOrPut(ids[i]) { Found(rank, hn) }
            f.rank = max(f.rank, rank)
            f.hn = f.hn || hn
        }
    }

    // ---- search --------------------------------------------------------------------------------

    internal enum class Retry { NONE, TYPOS, NEARBY_SPELLING }

    /** One region's search, the server's `search` as it is. */
    fun search(p: SearchParams): List<Hit> = begin(p).let {
        val near = it.wantsVillage(foundHouse = it.foundHouse, foundStreet = it.foundStreet) && it.lookNearVillage()
        it.finish(typo = !it.strong && !near, foundStreet = it.foundStreet, calledNear = it.calledNear, nearVillage = near)
    }

    /**
     * A search scored without the typo retry. With several regions the retry runs only when no
     * region found a strong match (`strong`), as the server decides it over all its data: one
     * region's places found are no reason for typos in another's. The same goes for the houses of
     * misspelled streets when a region has the street typed (`foundStreet`).
     */
    inner class Pending internal constructor(
        val strong: Boolean,
        /** No nearby or well-known result here rules out a similar spelling in any region. */
        val onlyDistant: Boolean,
        /**
         * A street has the words typed besides the house number: then it lacks the number, and a
         * street with a similar name that has it is another address ("Neue Straße 22 Querfurt",
         * not Neuwerkstraße 22 in Erfurt).
         */
        val foundStreet: Boolean,
        /** A shop, a doctor or the like around the map is called what was typed (search.rs `called_near`). */
        val calledNear: Boolean,
        /** A house is among the hits. */
        val foundHouse: Boolean,
        /** Looks for the house near a village typed (`nearVillage`); null for a query that is no such address. */
        private val village: (() -> List<Hit>)?,
        private val run: (retry: Retry, foundStreet: Boolean, nearVillage: Boolean, near: List<Hit>) -> List<Hit>,
    ) {
        private var near: List<Hit> = emptyList()

        /** The address isn't there as typed: look near its village. Both as decided over all regions searched. */
        fun wantsVillage(foundHouse: Boolean, foundStreet: Boolean) = village != null && !foundHouse && !foundStreet

        /** Whether this region has the house near the village. */
        fun lookNearVillage(): Boolean {
            near = village?.invoke().orEmpty()
            return near.isNotEmpty()
        }

        /** As decided over all regions searched. */
        fun finish(
            typo: Boolean,
            foundStreet: Boolean,
            calledNear: Boolean,
            nearVillage: Boolean = false,
            onlyDistant: Boolean = this.onlyDistant,
        ): List<Hit> {
            val retry = when {
                typo -> Retry.TYPOS
                onlyDistant && !nearVillage -> Retry.NEARBY_SPELLING
                else -> Retry.NONE
            }
            val hits = run(retry, foundStreet, nearVillage, near)
            if (calledNear && !this.calledNear) for (h in hits) h.score -= h.ifCalled
            return hits
        }
    }

    /** One more bounded lookup for a sight named with its town. Only its own city counts. */
    private fun sights(p: SearchParams, ctx: Ctx, sight: Sight, found: HashMap<Int, Found>) {
        val needs = sight.town.split(' ').mapTo(ArrayList(), ctx.sets::nameOrCtx)
        if (sight.translations.isEmpty()) {
            sight.name.split(' ').mapTo(needs, ctx.sets::nameWord)
        } else {
            val words = sight.translations + sight.name.substringAfterLast(' ')
            needs += unionAll(words.map(ctx.sets::nameWord))
        }
        for (id in filtered(intersectAll(needs), p, emptyList(), false).take(W.K_GLOBAL)) {
            if (id in found) continue
            val info = index.info(id) ?: continue
            val (k, v) = kvOf(id)
            if (info.parts[2] == 0 || !sight.called(k, v, info.names)) continue
            if (index.part(info.parts[2])?.values?.any { normPhrase(it) == sight.town } == true) {
                found[id] = Found(1, false, sight = true)
            }
        }
    }

    fun begin(p: SearchParams): Pending {
        val t0 = System.nanoTime()
        val raw = p.q.trim().let { if (it.codePointCount(0, it.length) > MAX_QUERY_CHARS) it.substring(0, it.offsetByCodePoints(0, MAX_QUERY_CHARS)) else it }
        val typed = QueryWords.of(raw).take(MAX_QUERY_WORDS)
        val words = typed.words
        if (words.isEmpty()) return Pending(
            strong = true, onlyDistant = false, foundStreet = false, calledNear = false, foundHouse = false, village = null,
        ) { _, _, _, _ -> emptyList() }
        val includes = p.tags.filter { it.kind != TagKind.EXCLUDE }
        val hasBias = p.bias != null && p.zoom > 4
        val levels = if (hasBias) localLevels(p.bias!!.second, p.zoom) else emptyList()
        val cells: List<Block> = levels.map { cellsAroundN(p.bias!!.first, p.bias.second, it, 1) }
        val lastPartial = !raw.endsWith(' ')
        val short = raw.codePointCount(0, raw.length) < 4 || raw.codePoints().allMatch { Character.isAlphabetic(it) }
        val ctx = Ctx(typed, lastPartial, if (lastPartial) 1 else 0, emptyList(), Sets())
        val (found, readings) = gather(p, ctx, short, includes, hasBias, cells)
        val bias = if (hasBias) Bias(p.bias!!.first, p.bias.second, p.zoom, p.scale) else null
        val q = RerankQuery(raw)
        if (words.size in 2..<MAX_QUERY_WORDS && !q.multiTerm && readings.isEmpty() && p.tags.isEmpty()) {
            val sight = Sight.read(q.norm)
            if (sight != null && found.values.none { it.rank == 3 }) sights(p, ctx, sight, found)
        }
        val tPools = System.nanoTime()
        val first = scoreInTown(p, ctx, q, found, readings, bias, short, includes, cells)
        var hits0 = first.hits
        var strong = first.strong
        // the candidates scored so far (no typo candidates among them)
        val seen = HashSet(found.keys)
        val foundHere = found.values.any { it.hn && !it.joined }

        // a street name typed as one word ("Rastatterstraße") is found written apart too
        // ("Rastatter Straße", as German writes streets named after a place), after the same name
        // as typed
        splitStreetWords(typed, lastPartial, !first.near)?.let { (split, phrases) ->
            val sraw = split.words.joinToString(" ") + if (lastPartial) "" else " "
            // the stem of a word being typed isn't complete either ("rastatter" of
            // "rastatterstraße"): as typed, the same name would score the same
            val typing = if (lastPartial && split.words.last() != words.last()) 2 else ctx.typing
            val sctx = Ctx(split, lastPartial, typing, phrases, Sets())
            val (sfound, sreadings) = gather(p, sctx, short, includes, hasBias, cells)
            sfound.keys.removeAll(seen)
            // (nothing found yet, but a house number typed: the street may have none, `scoreInTown`)
            if (sfound.isNotEmpty() || sreadings.isNotEmpty()) {
                // with the original's comma (the reranker's "multi term" query)
                val sq = RerankQuery((if (q.multiTerm) "," else "") + sraw)
                val scored = scoreInTown(p, sctx, sq, sfound, sreadings, bias, short, includes, cells)
                val (more, sstrong) = scored
                for (h in more) h.score -= W.SPLIT
                strong = strong || sstrong
                // those without the words next to each other may still be typo matches
                seen += sfound.keys.filter { it !in scored.offPhrase }
                hits0 = (hits0 + more).sortedWith(compareByDescending<Hit> { it.score }.thenBy { it.target })
            }
        }
        // the address in other words ("bd" for "boulevard", without "ul." or the flat's number, a
        // street word written in one with the name, Cyrillic in Latin letters): when nothing
        // matched well as typed, or no house was found for a house number
        val postcodes = index.rules.postcodes(typed)
        val house = readings.any { (i, _, _) -> postcodes.none { i in it } }
        // a numbered street alone: "2198. Sokak" elsewhere is a match, but the one here may be "2198 Sk."
        val numbered = !house && index.rules.streetNumbers(typed).any { it }
        fun missing() = !strong || numbered || (house && hits0.none { it.target.isHn })
        val rewritten = HashSet<Target>()
        // "Ermou Street" is Ερμού on the map: that a café on it is called "Street Coffee", or a street of
        // the next town "Ermou Street" in English, is no reason not to look for one here that is called
        // just the rest. (A letter or two may be an
        // abbreviation, but also the start of "Coffee": "C" is "Calle")
        val streetWord = words.withIndex().any { (i, w) ->
            w.length >= (if (lastPartial && i == words.lastIndex) 4 else 2) && index.rules.isStreetWord(w)
        }
        val missingStreet = !house && hasBias && streetWord
        if (missing() || missingStreet) {
            val others = listOfNotNull(latin(raw)?.let { Rewrite(QueryWords.of(it), emptyMap()) }) + index.rules.rewrites(typed)
            // a house "11/3" somewhere doesn't end the search for number 11, flat 3 of the street
            // typed: the scores decide, and between equals the whole number
            var enough = strong && !numbered
            var foundHouse = hits0.any { it.target.isHn }
            var foundStreet = !missingStreet
            for (r in others) {
                // ("Adrianou St" may find just the far one again)
                val without = r.query.words.none { index.rules.isStreetWord(it) }
                // (from here on only for that street)
                val streetOnly = enough && (!house || foundHouse)
                if (streetOnly && foundStreet) break
                val rraw = r.query.words.joinToString(" ") + if (lastPartial) "" else " "
                // "5 m. 3," without the flat: the number isn't being typed any more
                val partial = lastPartial && r.query.words.lastOrNull() == words.last()
                val rctx = Ctx(r.query, partial, if (partial) 1 else 0, emptyList(), Sets(r.same), r.same, r.country, r.whole)
                val (rfound, rreadings) = gather(p, rctx, false, includes, hasBias, cells)
                val rq = RerankQuery((if (q.multiTerm) "," else "") + rraw)
                val scored = scoreInTown(p, rctx, rq, rfound, rreadings, bias, false, includes, cells)
                val there = scored.hits.filter { h ->
                    (r.quarter.isEmpty() || inQuarter(h, r.quarter)) && (r.postcode == null || hasPostcode(h, listOf(r.postcode)))
                }
                val all = r.quarter.isEmpty() && r.postcode == null
                val found = there.filter { (!r.whole || it.target.isHn) && (!streetOnly || it.target in scored.streets) }
                for (h in found) h.score -= if (r.whole) W.SPLIT - 0.05 else W.SPLIT
                // (found as typed too, each word in another of its names: the better counts)
                val more = found.filter { h -> hits0.none { it.target == h.target && it.score >= h.score } }
                hits0 = hits0.filter { h -> more.none { it.target == h.target } }
                more.filter { it.target.isHn }.mapTo(rewritten) { it.target }
                strong = strong || (scored.strong && found.isNotEmpty())
                if (!r.whole) {
                    enough = enough || (scored.strong && (all || there.isNotEmpty()))
                    foundStreet = foundStreet || (without && scored.streets.isNotEmpty())
                    foundHouse = foundHouse || found.any { it.target.isHn }
                }
                // (those left out for their postcode may still be typo matches: the street, without the house)
                if (r.postcode == null) seen += rfound.keys
                hits0 = (hits0 + more).sortedWith(compareByDescending<Hit> { it.score }.thenBy { it.target })
            }
        }
        // a house with the whole address: the postcodes alone, which have less of it, come after it
        // (not for "1300 Wavre", where a house 1300 has the postcode for its number)
        if (house) {
            val pcs = postcodes.map { words.slice(it).joinToString("") }
            val best = hits0.firstOrNull { it.target in rewritten || hasPostcode(it, pcs) }?.score ?: Double.POSITIVE_INFINITY
            val before = hits0.filter { it.score >= best && !it.target.isHn && index.flags(it.target.doc) and F_POSTCODE != 0 }
            if (before.isNotEmpty()) {
                for (h in before) h.score = best - 0.001
                hits0 = hits0.sortedWith(compareByDescending<Hit> { it.score }.thenBy { it.target })
            }
        }
        // "407 11 Děčín": both numbers are the postcode's. In that town it comes before the houses 407 and 11
        // (not in a further town of the postcode, as on the server: a region has only its first)
        val halves = postcodes.firstOrNull { it.first < it.last }.takeIf { !house }
        val firstHouse = hits0.firstOrNull { it.target.isHn }?.score
        if (halves != null && firstHouse != null) {
            // (written in one word, as its document has it too: "00-110" has both halves of "110 00")
            val joined = ctx.sets.nameWord(words.slice(halves).joinToString(""))
            val there = intersectAll(words.filterIndexed { i, _ -> i !in halves }.map { ctx.sets.nameOrCtxOrSame(it) } + listOf(joined))
                .filterTo(HashSet()) { index.flags(it) and F_POSTCODE != 0 }
            // ("294 11 Loukov": the postcode names another village, but the house 11 in Loukov has it)
            val code = listOf(words.slice(halves).joinToString(""))
            // (not "Loukov 1329, 294 11", where 1329 only looks like a postcode too, nor a street typed with its
            // postcode: "Dlouhá 110 00")
            val town = words.filterIndexed { i, _ -> i !in halves }
            val ofHouse = if (there.isNotEmpty()) emptyList() else hits0.filter {
                it.target.isHn && it.score == firstHouse && hasPostcode(it, code) && inTown(it, town) &&
                    normPhrase(index.housenumbers(it.target.doc)[it.target.hn].text) in words.slice(halves)
            }.map { index.info(it.target.doc)?.countryCode }
            // (several stay in their order)
            var score: Double = firstHouse
            for (h in hits0.asReversed()) if (!h.target.isHn && h.score <= firstHouse) {
                val id = h.target.doc
                // (other countries may have the same number)
                if (id in there || ofHouse.isNotEmpty() && isPostcode(id, code) && index.info(id)?.countryCode in ofHouse) {
                    score += 0.001
                    h.score = score
                }
            }
            hits0 = hits0.sortedWith(compareByDescending<Hit> { it.score }.thenBy { it.target })
        }
        if (house) hits0 = houseBeforeItsStreet(hits0, rewritten)
        val tScore = System.nanoTime()
        val hits = hits0
        // a village the address doesn't know ("Hendolfstraat 15 Steenhuffel", in Londerzeel): the house near it
        // (not when a street with every word lacks the number, which a search of some layers can't see)
        // ("Hoefkade 1015 's-Gravenhage": the only number typed looks like a postcode, but may be the house's; at
        // the start, "1840 Londerzeel Heide", it is one)
        val only = postcodes.singleOrNull()?.takeIf { it.first > 0 && it.first == it.last }?.first
        val houseOrPostcode = !house && readings.any { (i, _, _) -> i == only }
        val address = (house && postcodes.isEmpty() || houseOrPostcode) && p.tags.isEmpty() && p.layers.isEmpty()
        val village = if (address) ({ nearVillage(p, ctx, readings, bias) }) else null
        val onlyDistant = p.bias != null && p.zoom >= 13 && p.scale < 1.0 && !first.near &&
            (!strong || first.strong && distantPoint(p, hits.firstOrNull()))
        return Pending(strong, onlyDistant, foundHere, first.calledNear, hits.any { it.target.isHn }, village) { retry, foundStreet, nearVillage, near ->
            val all = if (near.isEmpty()) hits else (hits + near).sortedWith(compareByDescending<Hit> { it.score }.thenBy { it.target })
            val codes = if (house) emptyList() else postcodes.map { words.slice(it).joinToString("") }
            typoAndFinish(p, retry, nearVillage, words, codes, ctx, q, readings, house && !foundStreet, seen, bias, short, includes, cells, levels, all, t0, tPools, tScore)
        }
    }

    /** search.rs `run`: the first k matches globally, in the bias cells, then in wider ones. */
    private fun pick(
        p: SearchParams,
        cells: List<Block>,
        found: HashMap<Int, Found>,
        matches: IntArray,
        rank: Int,
        hn: Boolean,
        kg: Int,
        kl: Int,
    ): Boolean {
        addFound(found, matches, kg, rank, hn)
        if (matches.size < kg) return true
        // each once: the blocks around the map overlap
        val near = HashSet<Int>()
        for (c in cells) {
            val local = firstIn(matches, c, kl)
            near += local.asIterable()
            addFound(found, local, kl, rank, hn)
        }
        if (cells.isNotEmpty()) {
            val (lon, lat) = p.bias!!
            for ((z, r) in WIDER_CELLS) {
                if (near.size >= W.NEAR_WANTED) break
                val local = firstIn(matches, cellsAroundN(lon, lat, z, r), kl)
                near += local.asIterable()
                addFound(found, local, kl, rank, hn)
            }
        }
        return false
    }

    /**
     * search.rs `streets_without_numbers`: the streets of the name and town typed that have no house
     * number at all in the index. (The houses of "Reinach AG" are no houses of the street in "Reinach".)
     * And those that only lack the number typed, if it has an addition.
     */
    private fun streetsWithoutNumbers(
        p: SearchParams,
        ctx: Ctx,
        readings: List<Triple<Int, String, List<String>>>,
        includes: List<TagFilter>,
        cells: List<Block>,
    ): Set<Int> {
        val sets = ctx.sets
        val streets = HashSet<Int>()
        // (a street and its town: not every Berliner Straße for "Berlin 10")
        val (additions, others) = readings.filter { it.third.size > 1 }.partition { (_, hn, _) -> hasAddition(hn) }
        val plain = others.mapTo(LinkedHashSet()) { it.third }
        for (rest in plain + additions.map { it.third }) {
            val country = listOfNotNull(ctx.country?.let(index::ctxWord))
            val each = intersectAll(rest.map(sets::nameOrCtxOrSame) + country)
            val oneName = unionAll(rest.map(sets::namePrefixOrSame))
            val all = intersect(each, oneName).filter { KINDS.getOrNull(index.kind(it)) == "street" }.toIntArray()
            val found = HashMap<Int, Found>()
            pick(p, cells, found, filtered(all, p, includes, false, emptyList()), 0, true, W.K_GLOBAL / 2, W.K_LOCAL * 2)
            found.keys.filterTo(streets) { id ->
                val info = index.info(id) ?: return@filterTo false
                // (nor every Rue Haute for "Rue Haute 13-Parix", where what is read as the addition may be the town)
                streetTyped(info.names, rest, ctx.same) && (rest in plain || townTyped(index, info, rest, ctx.same))
            }
        }
        return streets
    }

    /**
     * search.rs `gather`: the candidates of a query (its words in `ctx`), which of the cheap
     * queries found each, and the query's "street number" readings.
     */
    private fun gather(
        p: SearchParams,
        ctx: Ctx,
        short: Boolean,
        includes: List<TagFilter>,
        hasBias: Boolean,
        cells: List<Block>,
    ): Pair<HashMap<Int, Found>, List<Triple<Int, String, List<String>>>> {
        val words = ctx.words
        val sets = ctx.sets
        val found = HashMap<Int, Found>()

        // (the country's code is a word of every address there)
        val there = ctx.country?.let(index::ctxWord)
        fun pool(ids: IntArray, hiddenToo: Boolean): IntArray =
            filtered(if (there == null) ids else intersectAll(listOf(ids, there)), p, includes, hiddenToo)

        fun run(matches: IntArray, rank: Int, hn: Boolean, kg: Int, kl: Int) = pick(p, cells, found, matches, rank, hn, kg, kl)

        // all words as name prefixes
        run(pool(intersectAll(words.map(sets::namePrefixOrSame)), false), 2, false, W.K_GLOBAL, W.K_LOCAL)
        // all words as whole name words
        run(pool(intersectAll(words.map(sets::nameWordOrSame)), false), 3, false, W.K_GLOBAL / 2, W.K_LOCAL / 2)
        // of a kind of place those around the map: the most important of all that "castle" begins would crowd
        // out the castle in the next town
        val kindTags = KIND_TAGS[normPhrase(p.q)].takeIf { includes.isEmpty() }
        if (kindTags != null) {
            val named = pool(intersectAll(words.map(sets::namePrefixOrSame)), false)
            val ofKind = BooleanArray(index.kvKey.size) { isOne(kindTags, index.kvKey[it], index.kvValue[it]) }
            run(named.filter { ofKind[index.kv(it)] }.toIntArray(), 2, false, W.K_GLOBAL / 2, W.K_LOCAL)
        }
        if (!short && words.size > 1) {
            // each word in the name or the address, at least one in the name
            val each = intersectAll(words.map(sets::nameOrCtxOrSame))
            val oneName = unionAll(words.map(sets::namePrefixOrSame))
            run(pool(intersect(each, oneName), false), 1, false, W.K_GLOBAL, W.K_LOCAL)
        }
        // postcodes typed with a city or a street: the postcode itself
        val postcodes = index.rules.postcodes(ctx.query)
        for (at in postcodes) {
            // (written in one or not, whatever the index has)
            val parts = words.subList(at.first, at.last + 1)
            val one = sets.nameWord(parts.joinToString(""))
            val ids = unionAll(listOf(one, intersectAll(parts.map(sets::nameWord))))
                .filter { index.flags(it) and F_POSTCODE != 0 }.toIntArray()
            addFound(found, pool(ids, false), 5, 3, false)
        }
        // streets for "street number" readings (hidden streets too)
        val readings = if (ctx.whole) wholeReadings(ctx.query, index.rules) else hnReadings(ctx.query, index.rules)
        val asked = HashSet<Pair<Int, List<String>>>()
        // (those with an addition last: what only they find is `Found.joined`)
        val (additions, others) = readings.partition { (_, hn, _) -> hasAddition(hn) }
        var plain: Set<Int>? = null
        for ((at, reading) in (others + additions).withIndex()) {
            val (i, _, rest) = reading
            if (at == others.size) plain = HashSet(found.keys)
            // ("18/2" and "18-2" are numbers of the same streets)
            if (!asked.add(i to rest)) continue
            val each = intersectAll(rest.map(sets::nameOrCtxOrSame))
            val oneName = unionAll(rest.map(sets::namePrefixOrSame))
            val streets = intersect(each, oneName).filter { index.flags(it) and F_HAS_HN != 0 }.toIntArray()
            val ok = pool(streets, true)
            // (streets with the postcode typed before those that only fit without it: of the many
            // "Kerkstraat" that have a number 2, the one in 1910)
            val withPostcode = postcodes.any { rest.containsAll(words.slice(it)) }
            val complete = run(ok, if (withPostcode) 1 else 0, true, W.K_GLOBAL / 2, W.K_LOCAL * 2)
            if (hasBias && !complete) {
                val (lon, lat) = p.bias!!
                addFound(found, firstIn(ok, cellsAroundN(lon, lat, 12, 2), W.K_LOCAL * 2), W.K_LOCAL * 2, 0, true)
            }
            // streets with all the words in their name: "Rue de Strassen 14" is no "Rue de la
            // Chapelle 14" in the town of Strassen, whose streets would fill the pool above (and,
            // nearer to the map, the pre-selection: they come first, as the name prefixes they are)
            if (!complete && rest.size > 1) {
                val named = intersectAll(rest.map(sets::namePrefixOrSame)).filter { index.flags(it) and F_HAS_HN != 0 }.toIntArray()
                run(pool(named, true), 2, true, W.K_GLOBAL / 2, W.K_LOCAL * 2)
            }
            // "street number, city": the words before the number in the street's name, those after
            // it in its name or address. A house whose address city isn't its street's ("Rue de
            // Luxembourg 187, Rollingen" on Mersch's street) is on a hidden street of its own with
            // no importance: the first pool keeps the most important streets of the town, the one
            // with all the words in the street's name needs the city in it.
            val street = rest.subList(0, minOf(i, rest.size))
            val city = rest.subList(minOf(i, rest.size), rest.size)
            if (!complete && street.isNotEmpty() && city.isNotEmpty()) {
                val named = intersectAll(street.map(sets::namePrefixOrSame) + city.map(sets::nameOrCtxOrSame))
                    .filter { index.flags(it) and F_HAS_HN != 0 }.toIntArray()
                run(pool(named, true), 2, true, W.K_GLOBAL / 2, W.K_LOCAL * 2)
            }
        }
        plain?.let { for ((id, f) in found) f.joined = id !in it }
        return found to readings
    }

    /** search.rs `nearby_spelling`: the exact result and the nearby sight may be in different regions. */
    private fun distantPoint(p: SearchParams, top: Hit?): Boolean {
        val (lon, lat) = p.bias ?: return false
        if (top == null || top.target.isHn || distKm(lon, lat, top.lon, top.lat) < 50.0) return false
        return index.importance(top.target.doc) < KNOWN_SIGHT && KINDS.getOrNull(index.kind(top.target.doc)) in POINTS
    }

    /** One local name prefix, then compare the whole name. No fuzzy word lookup. */
    private fun nearbySpelling(p: SearchParams, ctx: Ctx, q: RerankQuery): Int? {
        val (lon, lat) = p.bias ?: return null
        if (p.bbox != null || p.tags.isNotEmpty() || p.layers.isNotEmpty() || q.multiTerm) return null
        val letters = q.norm.codePoints().filter { Character.isAlphabetic(it) }.count()
        if (letters < 8 || q.norm.any { it.isDigit() } || isKind(q.norm)) return null
        // Skip short words like "the". Three letters use the stored prefix list (RegionIndex.namePrefix).
        val word = ctx.words.firstOrNull { it.codePointCount(0, it.length) >= 4 } ?: return null
        val prefix = firstChars(word, 3) ?: return null
        val block = cellsAroundN(lon, lat, 10, 1)
        // Avoid reading the prefix list in downloaded regions outside these cells.
        val box = index.bbox
        if (box.size == 4 && box[0] < box[2] && box[1] < box[3]) {
            val (west, north) = tile(box[0], box[3], block.z)
            val (east, south) = tile(box[2], box[1], block.z)
            if (east < block.x0 || west > block.x1 || south < block.y0 || north > block.y1) return null
        }
        val edits = if (letters >= 14) 2 else 1
        var checked = 0
        for (id in ctx.sets.namePrefix(prefix)) {
            if (checked == 12) break
            if (!inBlock(id, block) || index.flags(id) and F_HIDDEN != 0) continue
            checked++
            if (index.importance(id) < KNOWN_SIGHT || KINDS.getOrNull(index.kind(id)) !in POINTS ||
                distKm(lon, lat, index.lon(id), index.lat(id)) > 10.0
            ) continue
            val names = index.info(id)?.names ?: continue
            if (listOfNotNull(names["default"], names[p.lang]).any { editDistance(q.norm, normPhrase(it), edits, false) != null }) {
                return id // most important first
            }
        }
        return null
    }

    private fun typoAndFinish(
        p: SearchParams,
        retry: Retry,
        /**
         * The house is there near the village typed: then no typos, but "Vooruitgangsstraat 21
         * Harelbeke" is there without the s, and in the next town with it: a letter too many or
         * too few of two equal ones counts first.
         */
        doubled: Boolean,
        words: List<String>,
        /** the postcodes typed (each in one word), when no house number is */
        postcodes: List<String>,
        ctx: Ctx,
        q: RerankQuery,
        readings: List<Triple<Int, String, List<String>>>,
        /** a house number typed, and no street with houses has the other words as typed */
        addressTypos: Boolean,
        seen: Set<Int>,
        bias: Bias?,
        short: Boolean,
        includes: List<TagFilter>,
        cells: List<Block>,
        levels: List<Int>,
        hits0: List<Hit>,
        t0: Long,
        tPools: Long,
        tScore: Long,
    ): List<Hit> {
        var tTypo = tScore
        var typoTried = false
        var hits = hits0
        // Photon's lenient retry (typos); not for tag-filtered queries
        val tagFiltered = p.tags.any { it.kind != TagKind.EXCLUDE }
        val typo = retry == Retry.TYPOS
        val spelling = if (retry == Retry.NEARBY_SPELLING) nearbySpelling(p, ctx, q) else null
        if ((typo || doubled || spelling != null) && !tagFiltered && words.any { autoDistance(it) > 0 }) {
            // the bias cells and the finest level around the point
            val typoCells = ArrayList<Block>()
            if (cells.isNotEmpty()) typoCells += cells[0]
            levels.withIndex().drop(1).firstOrNull { it.value == 12 }?.let { typoCells += cells[it.index] }
            // an address with a typo: its streets, and then the house
            val streets = if (addressTypos && (typo || doubled)) typoStreets(p, ctx, readings, includes, typoCells, every = doubled) else HashMap()
            if (doubled) streets.keys.retainAll { id -> index.info(id)?.let { isDoubled(it.names, q.norm) } == true }
            if (streets.isNotEmpty()) {
                val known = hits.mapTo(HashSet()) { it.target }
                val more = score(p, ctx, q, streets, readings, bias, short, true).hits.filter { it.target.isHn && it.target !in known }
                // (less than another typo loses: a house is a surer sign, and the town or the
                // postcode alone, which has only some of the words, comes after it)
                for (h in more) h.score -= W.SPLIT
                hits = (hits + more).sortedWith(compareByDescending<Hit> { it.score }.thenBy { it.target })
            }
            val fz = if (typo) typoCandidates(p, ctx, includes, typoCells) else HashMap()
            if (spelling != null) fz[spelling] = Found(1, false)
            tTypo = System.nanoTime()
            typoTried = true
            for (id in seen) fz.remove(id)
            if (fz.isNotEmpty()) {
                val (more, _) = score(p, ctx, q, fz, emptyList(), bias, short, true)
                for (h in more) h.score -= W.FUZZY
                hits = (hits + more).sortedWith(compareByDescending<Hit> { it.score }.thenBy { it.target })
            }
        }
        val out = finish(p, postcodeBeforeItsArea(hits, postcodes))
        trace?.let { t ->
            fun ms(a: Long, b: Long) = "%.1f".format((b - a) / 1e6)
            val end = System.nanoTime()
            val typo = if (typoTried) "typo candidates ${ms(tScore, tTypo)}, typo score ${ms(tTypo, end)}" else "typo none"
            t("${p.q}: ${seen.size} candidates, pools ${ms(t0, tPools)} ms, score ${ms(tPools, tScore)}, $typo, total ${ms(t0, end)}")
        }
        return out
    }

    /**
     * search.rs `Scored`: the hits, whether one matched well (no typo search), whether one near
     * the map did, whether something around it is called what was typed, the candidates left out for not having the words written apart next to each
     * other (`Ctx.phrases`), and the street to look for when the houses found are elsewhere and no
     * candidate is their street in the town typed.
     */
    private class Scored(
        val hits: List<Hit>,
        val strong: Boolean,
        val near: Boolean,
        val calledNear: Boolean,
        /** the streets near the map whose whole name was typed */
        val streets: Set<Target>,
        val offPhrase: Set<Int>,
        val look: Look? = null,
    ) {
        operator fun component1() = hits
        operator fun component2() = strong
    }

    /**
     * `typing`: words at the end still being typed (the last one, or both halves of a last word
     * written apart); `phrases`: the words written apart, which must be next to each other in the
     * name in this order ("rastatter strasse"; "Hermann-Müller-Würtz-Straße" is no "müller strasse").
     */
    private inner class Ctx(
        val query: QueryWords,
        val lastPartial: Boolean,
        val typing: Int,
        val phrases: List<List<String>>,
        val sets: Sets,
        /** other ways to write some of the words ("bd": "boulevard"), in a query's second search */
        val same: SameWords = emptyMap(),
        /** only places in this country, which the query named */
        val country: String? = null,
        /** `Rewrite.whole` */
        val whole: Boolean = false,
    ) {
        val words: List<String> get() = query.words

        // The typo retry scores against the same word frequencies as the exact search.
        val frequencies by lazy { idf(this) }
    }

    /**
     * The typo search's candidates: each long enough word as typed or within Photon's edit
     * distance of a name word (found through the index's three-character chunks, so a wrong
     * first letter is found too), with all of them or all but one or two matching.
     */
    private fun typoCandidates(
        p: SearchParams,
        ctx: Ctx,
        includes: List<TagFilter>,
        cells: List<Block>,
    ): HashMap<Int, Found> {
        val must = ArrayList<IntArray>()
        val optional = ArrayList<IntArray>()
        for ((i, w) in ctx.words.withIndex()) {
            if (autoDistance(w) == 0) {
                must += ctx.sets.nameOrCtx(w)
            } else {
                optional += ctx.sets.nearName(w, i + 1 == ctx.words.size && ctx.lastPartial)
            }
        }
        val n = optional.size
        val required = when {
            n > 6 -> n - 2
            n > 2 -> n - 1
            else -> n
        }
        // documents in at least `required` of the optional lists
        var ids = atLeast(optional, required)
        for (m in must) ids = intersect(ids, m)
        ids = filtered(ids, p, includes, false)
        val fz = HashMap<Int, Found>()
        addFound(fz, ids, W.K_GLOBAL, 1, false)
        for (c in cells.take(W.FUZZY_ON - 1)) addFound(fz, firstIn(ids, c, W.K_LOCAL), W.K_LOCAL, 1, false)
        return fz
    }

    /**
     * The streets with house numbers (hidden ones too) for an address with a typo ("Pfarrtsraße 19
     * Mariapfarr"): the house number is no word of the street, so they are asked for by the other
     * words of up to two readings, each as typed or within its edit distance of a word of the name
     * or the address, the short ones as typed.
     */
    private fun typoStreets(
        p: SearchParams,
        ctx: Ctx,
        readings: List<Triple<Int, String, List<String>>>,
        includes: List<TagFilter>,
        cells: List<Block>,
        /** only streets with every word */
        every: Boolean,
    ): HashMap<Int, Found> {
        val streets = HashMap<Int, Found>()
        val asked = ArrayList<List<String>>()
        val (additions, others) = readings.partition { (_, hn, _) -> hasAddition(hn) }
        for ((at, reading) in (others + additions).withIndex()) {
            val rest = reading.third
            val joined = at >= others.size
            if (asked.size == 2 && !joined) continue
            val (long, short) = rest.partition { autoDistance(it) > 0 }
            // ("12 a": what is found without the "a" includes what is found with it)
            if (long.isEmpty() || asked.any(rest::containsAll)) continue
            asked += rest
            val near = long.map(ctx.sets::nearNameOrCtx)
            val must = short.map(ctx.sets::nameOrCtx)
            // with all words, else without one: that lets every street of the town in
            for (less in 0..(if (long.size > 2 && !every) 1 else 0)) {
                var ids = atLeast(near, long.size - less)
                for (m in must) ids = intersect(ids, m)
                ids = filtered(ids.filter { index.flags(it) and F_HAS_HN != 0 }.toIntArray(), p, includes, true)
                if (ids.isEmpty()) continue
                val before = HashSet(streets.keys)
                addFound(streets, ids, W.K_GLOBAL, 1, true)
                for (c in cells.take(W.FUZZY_ON - 1)) addFound(streets, firstIn(ids, c, W.K_LOCAL), W.K_LOCAL, 1, true)
                if (joined) for ((id, f) in streets) if (id !in before) f.joined = true
                break
            }
        }
        return streets
    }

    /** The address words within `max` edits of `w` that don't start with it, given the name words that are (`near`, ids). */
    private fun similarAddressWords(w: String, max: Int, near: IntArray): List<String> {
        val a = w.codePoints().toArray()
        val d = Distance()
        val names = index.words()
        // nearly every address word is the name of a place or street too, whose word list finds
        // them quickly; the few others are compared one by one
        val others = index.addressOnlyWords.filter {
            d.load(it)
            d.within(a, max, false)
        }
        return (near.toList().mapNotNull(names::get) + others).filter { !it.startsWith(w) }
    }

    /**
     * The ids of the name words within `max` edits of `w` (or starting within one edit of it
     * while it is being typed), ascending: tantivy's fuzzy and fuzzy prefix queries of search.rs.
     * One edit: every string one edit away, looked up in the word list (a short word has too few
     * chunks to find its neighbours by: "rwee" shares none with "rewe"). Two edits: through the
     * three-character chunks.
     */
    private fun similarWords(w: String, max: Int, last: Boolean): IntArray {
        val list = index.words()
        val out = IntList(256)
        if (last) {
            for (v in oneEditAway(w, list::lettersAfter)) {
                val r = list.startingWith(v)
                for (id in r) out.add(id)
            }
        } else if (max == 1) {
            for (v in oneEditAway(w, list::lettersAfter)) list.find(v).let { if (it >= 0) out.add(it) }
        }
        if (max >= 2) out.addAll(trigramNeighbours(w, max))
        return sortedDistinct(out.toArray())
    }

    /** The name words within `max` edits of `w`, through the trigrams they share. */
    private fun trigramNeighbours(w: String, max: Int): IntArray {
        val grams = trigrams(w)
        val len = w.codePointCount(0, w.length)
        // a word within `max` edits shares at least this many chunks (an edit changes at most 3,
        // a swap of two neighbours, one edit for `editDistance`, 4)
        val needed = max(1, grams.size - 4 * max)
        val list = index.words()
        val counts = IntArray(list.size)
        val touched = IntList(1024)
        for (g in grams) {
            for (id in index.trigramWords(g)) {
                if (id >= counts.size) continue
                if (counts[id]++ == 0) touched.add(id)
            }
        }
        val a = w.codePoints().toArray()
        val d = Distance()
        val out = IntList(256)
        for (k in 0 until touched.size) {
            val id = touched.data[k]
            val c = counts[id]
            if (c < needed) continue
            // (a word's bytes are at least its characters)
            if (list.byteLength(id) < len - max) continue
            val word = list.get(id) ?: continue
            val b = d.load(word)
            if (abs(b - len) > max) continue
            if (d.within(a, max, false)) out.add(id)
        }
        return out.toArray()
    }

    // ---- scoring -------------------------------------------------------------------------------

    /** What the query names of a result's address. */
    private enum class Named {
        /** its locality, district or city */
        TOWN,

        /** the municipality its village belongs to */
        AROUND,
    }

    private class Cand(
        val target: Target,
        val lon: Double,
        val lat: Double,
        var imp: Double,
        val cov: Double,
        val tx: Double,
        val rr: Double,
        var sel: Double,
        val all: Boolean,
        val other: Boolean,
        val group: Pair<String, String>?,
        val city: Named?,
        val key: String,
        /** km from the map's centre */
        val km: Double,
        /** in another country than the map's centre */
        val abroad: Boolean,
        /** taken off the final score: for being far away (`farTyped`), and the typos in a house's address */
        val less: Double,
        /** `Hit.ifCalled` */
        val ifCalled: Double = 0.0,
        /** `rr`, or 1 for one of the kind of place asked for */
        val called: Double = rr,
        /** `rr` as far as it says that the place searched for is found (`rerank` without `parts`) */
        val sure: Double = rr,
        /** a street, and whether its whole name was typed */
        val street: Boolean? = null,
        /** what it shares its importance with in the town typed */
        val what: String = "",
        /** a town, or a county or state with its extent (`townFirst`) */
        val lies: Lies? = null,
    )

    /** What a result is to another of the same name around it or in it. */
    private sealed interface Lies {
        /** a county or state */
        class Around(val extent: DoubleArray, val importance: Double) : Lies

        /** a city, town or village (no part of one); `village`: tagged as less than a town */
        class In(val importance: Double, val village: Boolean) : Lies
    }

    private fun lies(id: Int, info: DocInfo, key: String, value: String): Lies? {
        if (key != "place" && key != "boundary") return null
        return when (KINDS.getOrNull(index.kind(id))) {
            "county", "state" -> info.extent?.let { Lies.Around(it, index.importance(id)) }
            "city" -> Lies.In(index.importance(id), value == "village" || value == "hamlet" || value == "isolated_dwelling")
            // (the node of a city whose municipality is another place: Konya)
            "district" -> if (key == "place" && (value == "city" || value == "town")) Lies.In(index.importance(id), false) else null
            else -> null
        }
    }

    /** Puts a town before the county or state around it that has its name. (search.rs `town_first`) */
    private fun townFirst(sorted: List<Hit>, cands: List<Cand>): List<Hit> {
        val of = cands.filter { it.lies != null }.associateBy { it.target }
        val hits = sorted.toMutableList()
        var at = 0
        while (at < hits.size) {
            val area = of[hits[at].target]
            val around = area?.lies as? Lies.Around
            if (area != null && around != null) {
                val town = (at + 1 until hits.size).firstOrNull { i ->
                    val c = of[hits[i].target]
                    val lies = c?.lies as? Lies.In
                    lies != null && c.key == area.key && c.called >= min(area.called, 0.95) &&
                        lies.importance >= around.importance - (if (lies.village) W.TOWN_FIRST / 2 else W.TOWN_FIRST) &&
                        nearExtent(around.extent, c.lon, c.lat)
                }
                if (town != null) {
                    val hit = hits.removeAt(town)
                    // (more than the area's: with typos they are sorted once more)
                    hit.score = hits[at].score + 1e-9
                    hits.add(at, hit)
                    at++
                }
            }
            at++
        }
        return hits
    }

    private class Idf(val nameWord: DoubleArray, val namePrefix: DoubleArray, val ctxWord: DoubleArray, val ctxPrefix: DoubleArray) {
        fun score(m: List<Match>, partialLast: Boolean): Double {
            val n = m.size
            var s = 0.0
            for ((i, k) in m.withIndex()) {
                s += when {
                    k == Match.NAME_WORD && partialLast && i + 1 == n -> 0.3 * namePrefix[i]
                    k == Match.CTX_WORD && partialLast && i + 1 == n -> 0.15 * ctxPrefix[i]
                    k == Match.NAME_WORD -> nameWord[i]
                    k == Match.NAME_PREFIX -> 0.3 * namePrefix[i]
                    k == Match.CTX_WORD -> 0.5 * ctxWord[i]
                    k == Match.CTX_PREFIX -> 0.15 * ctxPrefix[i]
                    k == Match.NAME_FUZZY1 -> 0.5 * nameWord[i]
                    k == Match.NAME_FUZZY2 -> 0.25 * nameWord[i]
                    k == Match.CTX_FUZZY1 || k == Match.CTX_FUZZY2 -> 0.2 * ctxWord[i]
                    else -> 0.0
                }
            }
            return s
        }
    }

    private fun idf(ctx: Ctx): Idf {
        val n = max(nDocs, 1).toDouble()
        fun idf(df: Int) = ln(1.0 + (n - df + 0.5) / (df + 0.5))
        val w = ctx.words
        return Idf(
            DoubleArray(w.size) { idf(index.nameWordCount(w[it])) },
            DoubleArray(w.size) { idf(ctx.sets.namePrefix(w[it]).size) },
            DoubleArray(w.size) { idf(index.ctxWordCount(w[it])) },
            DoubleArray(w.size) { idf(ctx.sets.ctxCount(w[it])) },
        )
    }

    private fun wordSet(values: Collection<String>): HashSet<String> {
        val s = HashSet<String>()
        for (v in values) s.addAll(words(v))
        return s
    }

    /** How each query word matches (and, for typos, the document's word it matched). */
    private fun matches(
        words: List<String>,
        same: SameWords,
        lastPartial: Boolean,
        nameWords: Set<String>,
        ctxWords: Set<String>,
        fuzzy: Boolean,
    ): Pair<List<Match>, List<String>> {
        val corrected = ArrayList<String>(words.size)
        val m = words.mapIndexed { i, w ->
            val last = i + 1 == words.size && lastPartial
            val max = autoDistance(w)
            fun near(set: Set<String>): Pair<Int, String>? {
                if (!fuzzy || max == 0) return null
                var best: Pair<Int, String>? = null
                for (x in set) {
                    val full = editDistance(w, x, max, false)
                    val pre = if (full == null && last) editDistance(w, x, 1, true) else null
                    val d = full ?: pre ?: continue
                    val cand = d to x
                    if (best == null || d < best.first || (d == best.first && x < best.second)) best = cand
                }
                return best
            }
            // another way to write it, unless the word itself is in the name
            val others = same[w]
            if (others != null && w !in nameWords) {
                for ((set, kind) in listOf(nameWords to Match.NAME_WORD, ctxWords to Match.CTX_WORD)) {
                    others.firstOrNull { it in set }?.let {
                        corrected += it
                        return@mapIndexed kind
                    }
                }
            }
            val kind = when {
                w in nameWords -> Match.NAME_WORD
                nameWords.any { it.startsWith(w) } -> Match.NAME_PREFIX
                w in ctxWords -> Match.CTX_WORD
                ctxWords.any { it.startsWith(w) } -> Match.CTX_PREFIX
                else -> {
                    val nn = near(nameWords)
                    if (nn != null) {
                        corrected += nn.second
                        return@mapIndexed if (nn.first <= 1) Match.NAME_FUZZY1 else Match.NAME_FUZZY2
                    }
                    val nc = near(ctxWords)
                    if (nc != null) {
                        corrected += nc.second
                        return@mapIndexed if (nc.first <= 1) Match.CTX_FUZZY1 else Match.CTX_FUZZY2
                    }
                    Match.NONE
                }
            }
            corrected += w
            kind
        }
        return m to corrected
    }

    /**
     * How far a street found by the typo search is from the address typed: one for each letter to
     * correct, two for a word that isn't in its name or address (also a short one that something
     * only starts with, "b" and "Berlin" in "B 96 Berln"). Null when no word is in the street's
     * name (a short one as a whole, "Q7 24 Manheim"): that is some street of the town. Null either
     * when a longer word of the street typed is found nowhere ("Rue des Capucins 54" is not Rue des
     * Charretiers 54): one before the number, or after it and before the town in "54 Rue des
     * Capucins, Wiltz". (search.rs `slips`)
     */
    private fun slips(words: List<String>, m: List<Match>, numbers: List<Pair<Int, String>>, lastPartial: Boolean): Int? {
        var slips = 0
        var named = false
        var street = true
        val numberFirst = numbers.any { it.first == 0 }
        for ((i, k) in m.withIndex()) {
            if (numbers.any { it.first == i }) {
                street = street && i == 0
                continue
            }
            val short = autoDistance(words[i]) == 0
            val typing = lastPartial && i + 1 == words.size
            if (street && !short && k == Match.NONE) return null
            if (numberFirst && (k == Match.CTX_WORD || k == Match.CTX_PREFIX || k == Match.CTX_FUZZY1 || k == Match.CTX_FUZZY2)) street = false
            slips += when (k) {
                Match.NAME_FUZZY1, Match.CTX_FUZZY1 -> 1
                Match.NAME_FUZZY2, Match.CTX_FUZZY2, Match.NONE -> 2
                Match.NAME_PREFIX, Match.CTX_PREFIX -> if (short && !typing) 2 else 0
                Match.NAME_WORD, Match.CTX_WORD -> 0
            }
            named = named || k == Match.NAME_WORD || k == Match.NAME_FUZZY1 || k == Match.NAME_FUZZY2 || (k == Match.NAME_PREFIX && !short)
        }
        return if (named) slips else null
    }

    /**
     * A typo reranked as if the query had been typed right, corrected by each of the result's
     * names in turn, the best counts. The closest word of all its names can come from another
     * name than the one the query means: "brandenburgr" is as close to "brandenburg" (English
     * "Brandenburg Gate") as to "brandenburger" ("Brandenburger Tor"), and "brandenburg tor" is
     * no name of it. [corrected]: the words corrected by all names and the address together.
     */
    internal fun typoRerank(
        words: List<String>,
        corrected: List<String>,
        lastPartial: Boolean,
        names: Collection<String>,
        ctxWords: Set<String>,
        vw: View,
    ): Double {
        var best = rerank(RerankQuery(corrected.joinToString(" ")), vw)
        // With just one name, the correction using all names already used precisely this one.
        if (names.size == 1) return best
        for (n in names) {
            val (_, byName) = matches(words, emptyMap(), lastPartial, wordSet(listOf(n)), ctxWords, true)
            if (byName == corrected) continue
            best = max(best, rerank(RerankQuery(byName.joinToString(" ")), vw))
        }
        return best
    }

    /** Text match quality 0..1: name words best, then name prefixes, address words, prefixes. */
    private fun coverage(m: List<Match>, lastPartial: Boolean): Double {
        val n = m.size
        var s = 0.0
        for ((i, k) in m.withIndex()) {
            val last = i + 1 == n && lastPartial
            s += when (k) {
                Match.NAME_WORD -> if (last) 0.8 else 1.0
                Match.NAME_PREFIX -> if (last) 0.8 else 0.5
                Match.CTX_WORD -> 0.6
                Match.CTX_PREFIX -> if (last) 0.45 else 0.3
                Match.NAME_FUZZY1 -> 0.75
                Match.NAME_FUZZY2 -> 0.5
                Match.CTX_FUZZY1, Match.CTX_FUZZY2 -> 0.3
                Match.NONE -> 0.0
            }
        }
        return s / max(n, 1)
    }

    private fun countryNames(cc: String, lang: String): List<String> {
        val c = index.countries[cc.lowercase()] ?: return emptyList()
        return listOf(lang, "default").mapNotNull { c[it] }.map(::normPhrase)
    }

    private data class Address(val parts: List<Int>, val around: List<String>, val postcode: String?, val country: String) {
        constructor(info: DocInfo) : this(info.parts.asList(), info.around, info.postcode, info.countryCode)
    }

    /**
     * The rescoring terms, in the order they are taken out of the query (model.rs rescoring_terms, build.rs
     * address_terms): postcode, address parts and country, then the municipality, which is there twice if it is
     * called like its county.
     */
    private fun terms(info: DocInfo): List<String> {
        val out = HashSet<String>()
        for (id in info.parts) index.part(id)?.values?.forEach { out += normPhrase(it) }
        val postcode = info.postcode?.let { listOf(normPhrase(it), normPostcode(it)) }.orEmpty().filter { it.isNotEmpty() }.distinct()
        val cc = info.countryCode.lowercase()
        index.indexedCountryNames(cc).forEach { out += normPhrase(it) }
        out += cc
        out.remove("")
        out.removeAll(postcode.toSet())
        return postcode + out.sortedWith(::compareBytes) + info.around.filter { it !in postcode }
    }

    private fun view(id: Int, info: DocInfo, lang: String, terms: List<String>, countries: List<String>): View {
        fun list(k: String) = info.names[k]?.split(';')?.map(::normPhrase)?.filter { it.isNotEmpty() }.orEmpty()
        val short = list("short")
        val secondary = list("default") + list("alt") + short
        val raw = localized(info.names, lang, true)
        val name = raw?.let(::normPhrase)
        val others = ArrayList<String>()
        for ((k, v) in info.names.entries.sortedBy { it.key }) {
            if (k == "default" || k == "alt" || k == "old" || k == "short" || v == raw) continue
            for (n in if (k == "official") list(k) else listOf(normPhrase(v))) {
                if (n != name && n !in secondary && n !in others) others += n
            }
        }
        val old = info.names["old"]?.split(';')?.map(::normPhrase).orEmpty()
        return View(
            name = name,
            secondary = secondary,
            short = short,
            others = others,
            old = old,
            housenumber = info.housenumber?.let(::normPhrase),
            street = info.street?.let { localized(it, lang, false) }?.let(::normPhrase),
            terms = terms,
            countryCode = info.countryCode.lowercase(),
            countryNames = countries,
            importance = index.importance(id),
            local = info.names["default"]?.let { if (it == raw) name else normPhrase(it) }?.takeIf { it.isNotEmpty() },
        )
    }

    /** A house whose own quarter has these words in its name ("fener", "Fener Mah."). */
    private fun inQuarter(h: Hit, quarter: List<String>): Boolean {
        if (!h.target.isHn) return false
        val house = index.housenumbers(h.target.doc)[h.target.hn]
        return listOfNotNull(index.part(house.locality), index.part(house.district)).any { names ->
            val words = wordSet(names.values)
            quarter.all { it in words }
        }
    }

    /** This is one of its names (`typed` is folded). */
    private fun isName(names: Map<String, String>, typed: String): Boolean =
        names.values.flatMap { it.split(';') }.flatMap { it.split(" - ") }.any { normPhrase(it) == typed }

    /** The query has one of these names, but with one letter where the name has two of it, or the other way round. */
    private fun isDoubled(names: Map<String, String>, query: String): Boolean {
        fun once(s: String) = " " + s.filterIndexed { i, c -> i == 0 || s[i - 1] != c } + " "
        val typed = " $query "
        val typedOnce = once(query)
        return names.values.flatMap { it.split(';') }.flatMap { it.split(" - ") }.map(::normPhrase)
            .any { it.isNotEmpty() && " $it " !in typed && once(it) in typedOnce }
    }

    /** A village typed: where it is, its municipality (part id, 0: unknown), and how well it fits the map. */
    private class Village(val lon: Double, val lat: Double, val town: Int, val here: Double)

    /**
     * The houses "street number village" may mean when no address has all of these words: official
     * registers and the post write a village that OSM's addresses only know as a part of its
     * municipality. The village is a place of its own, so the house is on the street of that name
     * around it. (search.rs `near_village`. Looked for in each region on its own: village and
     * street are in one, as regions end at the borders of states and countries.)
     */
    private fun nearVillage(
        p: SearchParams,
        ctx: Ctx,
        readings: List<Triple<Int, String, List<String>>>,
        bias: Bias?,
    ): List<Hit> {
        // the villages of a split and the streets around them: each once, for all forms of the number ("15-17", "15/17")
        val asked = HashMap<Pair<List<String>, List<String>>, Pair<List<Village>, HashMap<Int, Found>>>()
        for ((i, hn, rest) in readings) {
            val n = rest.size
            val most = min(3, n - 1)
            // the words after the number, else up to three at the end ("15 Rue Haute Autelbas") or at the start
            val splits = when {
                i == 0 -> (1..most).map { rest.dropLast(it) to rest.takeLast(it) }
                i < n -> listOf(rest.take(i) to rest.drop(i))
                else -> (1..most).map { rest.drop(it) to rest.take(it) }
            }
            for ((street, village) in splits) {
                val name = street.joinToString(" ")
                val (places, found) = asked.getOrPut(street to village) {
                    val at = villages(p, ctx, village, bias)
                    at to streetsAround(ctx, street, name, at)
                }
                if (found.isEmpty()) continue
                // the address without its village
                val sctx = Ctx(QueryWords.spaced(street + hn), false, 0, emptyList(), Sets())
                val hits = score(p, sctx, RerankQuery("$name $hn"), found, listOf(Triple(street.size, hn, street)), bias, false, false).hits
                val best = hits.firstOrNull()?.score ?: continue
                val near = hits.mapNotNull { h ->
                    if (!h.target.isHn) return@mapNotNull null
                    val house = index.housenumbers(h.target.doc)[h.target.hn]
                    val town = index.info(h.target.doc)?.parts?.getOrNull(2) ?: 0
                    // (in the village's own municipality, as far as both are known)
                    places.map { v -> distKm(house.lon, house.lat, v.lon, v.lat) to v.here - if (town != 0 && v.town != 0 && town != v.town) 0.3 else 0.0 }
                        .filter { (km, _) -> km <= VILLAGE_KM }
                        .maxByOrNull { (km, here) -> here - 0.05 * km }
                        ?.let { h to it }
                }
                if (near.isEmpty()) continue
                val top = near.maxOf { (_, at) -> at.second }
                return near.map { (h, at) ->
                    val (km, here) = at
                    // (the nearest first, whatever their streets' importance)
                    h.score = best - W.SPLIT - 0.05 * km - (top - here)
                    h
                }
            }
        }
        return emptyList()
    }

    /** The places called exactly so: the best known, and those of the map's country and around the map. */
    private fun villages(p: SearchParams, ctx: Ctx, village: List<String>, bias: Bias?): List<Village> {
        val typed = village.joinToString(" ")
        val places = intersectAll(village.map(ctx.sets::nameWordOrSame))
            .filter { KINDS.getOrNull(index.kind(it)) in PLACES && index.flags(it) and F_HIDDEN == 0 }.toIntArray()
        val more = places.size > VILLAGES
        // (the country's code is a word of every address there, and may be one of an address elsewhere: French "de")
        val home = if (more && p.home != null) {
            intersect(places, index.ctxWord(p.home.lowercase())).asSequence()
                .filter { index.info(it)?.countryCode.equals(p.home, ignoreCase = true) }.take(VILLAGES).toList()
        } else {
            emptyList()
        }
        val around = if (more && bias != null) firstIn(places, cellsAroundN(bias.lon, bias.lat, 10, 1), VILLAGES) else IntArray(0)
        return (places.take(VILLAGES) + home + around.asIterable()).distinct().mapNotNull { id ->
            val info = index.info(id)?.takeIf { isName(it.names, typed) } ?: return@mapNotNull null
            // of villages with one name that of the map, and of its country
            val abroad = p.home != null && !info.countryCode.equals(p.home, ignoreCase = true)
            val here = (bias?.score(index.lon(id), index.lat(id)) ?: 0.0) - if (abroad) W.ABROAD else 0.0
            Village(index.lon(id), index.lat(id), info.parts.getOrNull(2) ?: 0, here)
        }
    }

    /** The streets with houses called exactly so around the villages. */
    private fun streetsAround(ctx: Ctx, street: List<String>, name: String, villages: List<Village>): HashMap<Int, Found> {
        val found = HashMap<Int, Found>()
        if (villages.isEmpty()) return found
        val named = intersectAll(street.map(ctx.sets::namePrefixOrSame))
        for (block in villages.map { cellsAroundN(it.lon, it.lat, 12, 2) }.distinct()) {
            val near = named.asSequence()
                .filter { inBlock(it, block) && KINDS.getOrNull(index.kind(it)) == "street" && index.flags(it) and F_HAS_HN != 0 }
                .take(W.K_LOCAL).filter { id -> index.info(id)?.let { isName(it.names, name) } == true }.toList().toIntArray()
            addFound(found, near, near.size, 2, true)
        }
        return found
    }

    /** Whether the house's town, with its quarters, has all of these words in its names (at least one). */
    private fun inTown(h: Hit, words: List<String>): Boolean {
        val house = index.housenumbers(h.target.doc)[h.target.hn]
        // (locality, district, city)
        val parts = index.info(h.target.doc)?.parts?.take(3).orEmpty() + house.locality + house.district
        val town = wordSet(parts.filter { it != 0 }.flatMap { index.part(it)?.values.orEmpty() })
        return words.isNotEmpty() && words.all { it in town }
    }

    /** Whether a document is one of these postcodes itself (each in one word). */
    private fun isPostcode(id: Int, postcodes: List<String>): Boolean =
        index.flags(id) and F_POSTCODE != 0 && index.info(id)?.names?.get("default")?.let { normPostcode(it) in postcodes } == true

    /** The hits with the one at `from` before the one at `to`, with a score that keeps it there. */
    private fun movedBefore(hits: List<Hit>, from: Int, to: Int): List<Hit> {
        val hit = hits[from].also { it.score = hits[to].score + 1e-9 }
        return hits.toMutableList().apply {
            removeAt(from)
            add(to, hit)
        }
    }

    /**
     * search.rs `postcode_before_its_area`. "7321 Vejle Kommune": the postcode is the smaller part of it, so it comes
     * before the whole municipality around it. Not before a town whose own postcode it is, "35750 Saint-Gonlay".
     */
    private fun postcodeBeforeItsArea(hits: List<Hit>, postcodes: List<String>): List<Hit> {
        if (postcodes.isEmpty()) return hits
        // (the first area without this postcode, and the first postcode in it)
        var area: Pair<Int, DoubleArray>? = null
        for ((at, h) in hits.take(20).withIndex()) {
            if (h.target.isHn) return hits
            val id = h.target.doc
            val info = index.info(id) ?: continue
            val around = area
            if (around == null) {
                if (index.flags(id) and F_POSTCODE != 0) return hits
                val wide = KINDS.getOrNull(index.kind(id)) in listOf("city", "district", "county", "state")
                val ofIt = info.postcode?.let { normPostcode(it) in postcodes } == true
                if (wide && !ofIt) area = info.extent?.let { at to it }
            } else if (nearExtent(around.second, h.lon, h.lat) && isPostcode(id, postcodes)) {
                return movedBefore(hits, at, around.first)
            }
        }
        return hits
    }

    /**
     * search.rs `house_before_its_street`. "St. Lorenzen 71", where the street is "St. Lorenzen" and its houses say
     * "Sankt Lorenzen": the house was only found in other words (`rewritten`), and comes before the street beside it.
     * Only if both names are the same but for such words: "Calle Mayor 5" is also looked for as "Mayor 5", and finds
     * Plaza Mayor 5.
     */
    private fun houseBeforeItsStreet(hits: List<Hit>, rewritten: Set<Target>): List<Hit> {
        val first = hits.firstOrNull() ?: return hits
        if (first.target.isHn || index.flags(first.target.doc) and F_STREET == 0) return hits
        val at = hits.indexOfFirst { it.target.isHn }
        if (at < 0 || hits[at].target !in rewritten) return hits
        if (distKm(first.lon, first.lat, hits[at].lon, hits[at].lat) >= 1.0) return hits
        fun names(id: Int) = index.info(id)?.names?.values.orEmpty().map(::normPhrase)
        val theirs = names(hits[at].target.doc)
        return if (names(first.target.doc).any { a -> theirs.any { b -> sameName(a, b) } }) movedBefore(hits, at, 0) else hits
    }

    /** The same words, or other ways to write them ("St." and "Sankt"). */
    private fun sameName(a: String, b: String): Boolean {
        val (one, other) = a.split(' ') to b.split(' ')
        return one.size == other.size && one.zip(other).all { (x, y) -> x == y || index.rules.isSameWord(x, y) }
    }

    /** A house with one of these postcodes (each in one word; a Dutch one also without its letters). */
    private fun hasPostcode(h: Hit, postcodes: List<String>): Boolean {
        if (!h.target.isHn || postcodes.isEmpty()) return false
        val own = index.postcodeText(index.housenumbers(h.target.doc)[h.target.hn].postcode)
        val pc = normPostcode(own ?: index.info(h.target.doc)?.postcode ?: return false)
        return postcodes.any { pc.startsWith(it) }
    }

    /**
     * Some of these names appear in the query as whole words, and not only because the result's own
     * name has them. One of them alone ("Bad Homburg") asks for the city, not for what is in it.
     */
    private fun namesInQuery(names: Collection<String>, q: RerankQuery, own: String): Boolean {
        if (!q.norm.contains(' ')) return false
        val qq = " ${q.norm} "
        val ownP = " $own "
        val all = names.map { " ${normPhrase(it)} " }
        return qq !in all && all.any { it.isNotBlank() && qq.contains(it) && !ownP.contains(it) }
    }

    /** The query names the result's locality, district or city. */
    private fun cityNamed(info: DocInfo, q: RerankQuery, own: String): Boolean {
        if (!q.norm.contains(' ')) return false
        return info.parts.take(3).filter { it != 0 }.any { id -> namesInQuery(index.part(id)?.values.orEmpty(), q, own) }
    }

    /** Whether a town may be meant by the word for a kind of place: Çeşme ("fountain"), Bergen ("berge"). */
    private enum class Town { CALLED, BEGUN, NO }

    /**
     * The names typed of the municipality around an address's village, when no locality, district or city of the address
     * is called so. None when all that is typed is a name of the address: then the town itself is meant.
     */
    private fun townsAround(info: DocInfo, terms: List<String>, q: RerankQuery, own: String): List<String> {
        if (info.around.isEmpty() || ' ' !in q.norm || q.norm in terms) return emptyList()
        val qq = " ${q.norm} "
        val ownP = " $own "
        val named = info.around.distinct().filter { " $it " in qq && " $it " !in ownP }
        if (named.isEmpty()) return named
        val parts = info.parts.take(3).filter { it != 0 }.flatMapTo(HashSet()) { index.part(it)?.values.orEmpty().map(::normPhrase) }
        return named.filter { it !in parts }
    }

    /**
     * Villages, mountains, rivers, stations and sights: whoever types their name often means one far
     * away. Not so for what is in every town (a doctor, an office, a shop, a street).
     */
    private fun geographic(key: String): Boolean = key in GEOGRAPHIC

    /**
     * What may be one of many of the same name in a town is one sort: shops, banks, offices and
     * their grounds. A sight and a stop are of the sort their tag says.
     */
    private fun sortOf(key: String, value: String): String {
        // (highway: no road here, but a bus stop or a platform)
        val stop = key == "highway" || key == "public_transport" || key == "aerialway" ||
            key == "amenity" && (value == "ferry_terminal" || value == "bus_station" || value == "taxi")
        return if (stop || geographic(key)) "$key=$value" else ""
    }

    /** Feature class for "same feature" rules: ways/areas of linear or area features. */
    private fun featureClass(osm: String, key: String): String? {
        if (osm.firstOrNull() != 'W' && osm.firstOrNull() != 'R') return null
        return when (key) {
            "place", "boundary" -> "place"
            "highway", "waterway", "railway", "landuse", "natural", "water", "leisure" -> key
            else -> null
        }
    }

    private fun kvOf(id: Int): Pair<String, String> {
        val kv = index.kv(id)
        return index.kvKey.getOrElse(kv) { "" } to index.kvValue.getOrElse(kv) { "" }
    }

    /** Index of the house number `want` (normalized) in a street's numbers. */
    fun findHn(street: Int, want: String): Int? {
        val list = index.housenumbers(street)
        var lo = 0
        var hi = list.size
        while (lo < hi) {
            val mid = (lo + hi) / 2
            val c = compareBytes(normHousenumber(list[mid].text), want)
            when {
                c < 0 -> lo = mid + 1
                c > 0 -> hi = mid
                else -> return mid
            }
        }
        return null
    }

    /**
     * Index of a house number range in a street's numbers that covers the house number `want`
     * (normalized; `hnRangeCovers`): for a number the street has no house of its own for
     * (`findHn`), the house of a range ("8B" in "8A-8C"). Reads the numbers from the start.
     */
    fun findHnRange(street: Int, want: String): Int? {
        if (hnNumber(want) == null) return null
        val list = index.housenumbers(street)
        return list.indices.firstOrNull { hnRangeCovers(normHousenumber(list[it].text), want) }
    }

    /** Index of the house with two numbers ("1234/12") of which one is `want`. (search.rs `find_hn_of_two`) */
    private fun findHnOfTwo(street: Int, want: String): Int? {
        val list = index.housenumbers(street)
        return list.indices.mapNotNull { i -> hnOneOfTwo(normHousenumber(list[i].text), want)?.let { it to i } }
            .minWithOrNull(compareBy({ it.first }, { it.second }))?.second
    }

    /** The highest of a street's numbers (0: it has none that is just a number). */
    private fun highestHn(street: Int): Int =
        index.housenumbers(street).maxOfOrNull { hnNumber(normHousenumber(it.text))?.first ?: 0 } ?: 0

    /**
     * `score`, with the streets of the town typed that the cheap questions left out: they ask for the
     * most important streets with numbers, whose county may be called like the town. (search.rs
     * `score_in_town`)
     */
    private fun scoreInTown(
        p: SearchParams,
        ctx: Ctx,
        q: RerankQuery,
        found: HashMap<Int, Found>,
        readings: List<Triple<Int, String, List<String>>>,
        bias: Bias?,
        short: Boolean,
        includes: List<TagFilter>,
        cells: List<Block>,
    ): Scored {
        val scored = score(p, ctx, q, found, readings, bias, short, false)
        if (p.tags.isNotEmpty() || (p.layers.isNotEmpty() && "street" !in p.layers && "house" !in p.layers)) return scored
        if (readings.isNotEmpty() && (p.layers.isEmpty() || "street" in p.layers) && scored.hits.none { it.target.isHn }) {
            val more = streetsWithoutNumbers(p, ctx, readings, includes, cells)
                .filter { id -> found[id].let { it == null || !it.hn || it.joined } }.toIntArray()
            if (more.isEmpty()) return scored
            // (the town typed is theirs: they fit without the house too)
            for (id in more) found[id]?.joined = false
            addFound(found, more, more.size, 1, true)
            return score(p, ctx, q, found, readings, bias, short, false)
        }
        val look = scored.look ?: return scored
        val sets = ctx.sets
        val country = index.ctxWord(look.country)
        fun kind(ids: IntArray, kind: String) =
            intersect(ids, country).filter { KINDS.getOrNull(index.kind(it)) == kind }.toIntArray()
        // (the town and its streets, whichever layers are asked for)
        val towns = filtered(kind(intersectAll(look.town.map(sets::nameWordOrSame)), "city"), p, includes, false, emptyList()).take(2)
        val words = intersectAll(look.street.map(sets::namePrefixOrSame) + look.town.map(sets::nameOrCtxOrSame))
        val streets = filtered(kind(words, "street"), p, includes, false, emptyList())
        val more = towns.flatMap { firstIn(streets, cellsAroundN(index.lon(it), index.lat(it), 12, 2), W.K_LOCAL).asList() }
            .filter { found[it]?.hn != true }.toIntArray()
        if (more.isEmpty()) return scored
        addFound(found, more, more.size, 2, true)
        return score(p, ctx, q, found, readings, bias, short, false)
    }

    /**
     * Puts the best street of the town typed before the houses of other towns (`TypedTown`): it
     * takes the place of the best of them, but stays after houses that are as typed.
     * Those on a street of another name only count if they come before the best one too. (search.rs
     * `street_first`)
     */
    private fun streetFirst(hits: List<Hit>, before: Before): List<Hit> {
        val first = hits.indexOfFirst { it.target in before.houses }
        if (first < 0) return hits
        val house = hits[first].score
        val at = hits.indexOfFirst { !it.target.isHn && it.target.doc in before.streets }
        if (at < 0 || hits[at].score > house) return hits
        val street = hits[at].target.doc
        val here = hits.take(at)
            .filterIndexed { i, h ->
                h.target.isHn && h.target !in before.houses && (i < first || street to h.target !in before.unlike)
            }.minOfOrNull { it.score - 0.001 } ?: Double.MAX_VALUE
        // (before others with the same score)
        val score = max(min(house + 0.0005, here), hits[at].score)
        val less = house - score + 0.001
        for (h in hits) if (h.target in before.houses) h.score -= less
        hits[at].score = score
        return hits.sortedWith(compareByDescending<Hit> { it.score }.thenBy { it.target })
    }

    private fun score(
        p: SearchParams,
        ctx: Ctx,
        query: RerankQuery,
        found: Map<Int, Found>,
        readings: List<Triple<Int, String, List<String>>>,
        bias: Bias?,
        short: Boolean,
        fuzzy: Boolean,
    ): Scored {
        if (found.isEmpty()) return Scored(emptyList(), false, false, false, emptySet(), emptySet())
        // the house numbers typed, each with its readings in order: "12a" and 12 for "12 a",
        // "14/1", "14-1", 14 and 1 for "14 1" (a number read with the next word is one number with
        // it); (number, reading)
        val hnWanted = ArrayList<Pair<Int, String>>()
        val hnOf = IntArray(ctx.words.size) { it }
        for ((i, hn, _) in readings) {
            if (ctx.query.numberWords.getOrNull(i) != hn && i + 1 < hnOf.size) hnOf[i + 1] = hnOf[i]
            hnWanted += hnOf.getOrElse(i) { i } to normHousenumber(hn)
        }
        val codes = airportCodesCount(p)
        val wimp = if (bias != null) p.scale else 1.0
        val idf = ctx.frequencies
        val allWords = idf.nameWord.sum()
        fun sel(text: Double, rr: Double, imp: Double, lon: Double, lat: Double, other: Boolean): Double {
            var s = W.SEL_TEXT * text + W.SEL_RERANK * rr + W.SEL_FACTOR * wimp * imp
            if (bias != null) s += W.SEL_FACTOR * (1.0 - wimp) * bias.decay(lon, lat)
            if (short && !other) s += W.SHORT
            return s
        }
        // "kino", "hastane": one around the map, not the memorial or the suburb called just that (as
        // typed: "Hotel, Alemania" is also searched as "hotel", in Germany)
        val kindTags = KIND_TAGS[normPhrase(p.q)]
        val kind = kindTags != null
        // km from the map's centre, and whether it is in another country (nothing if we don't know
        // ours, at sea: only a kind of place is one around there too)
        fun km(lon: Double, lat: Double) = if (p.bias == null || !kind && p.home == null) 0.0 else distKm(p.bias.first, p.bias.second, lon, lat)
        fun abroad(info: DocInfo) = p.home != null && !info.countryCode.equals(p.home, ignoreCase = true)
        // what a place abroad loses of its score
        fun border(km: Double, abroad: Boolean, lon: Double, lat: Double, imp: Double): Double {
            if (!abroad) return 0.0
            val unknown = 1.0 - ramp(imp, W.KNOWN, W.KNOWN_BY)
            return if (bias != null) W.ABROAD * bias.score(lon, lat) * ramp(km, 50.0, 50.0) * unknown else W.ABROAD_WEAK * unknown
        }
        val qlen = query.norm.codePointCount(0, query.norm.length)
        // less from 8 letters on, nothing from 12: that is hardly the start of another name
        val shortName = 1.0 - ramp(qlen.toDouble(), 8.0, 4.0)
        // on a wide map all in view is near
        val farSpotKm = bias?.radius?.coerceIn(W.FAR_SPOT_KM, W.FAR_KM) ?: W.FAR_KM
        // what is this far away loses this much when the word asks for one of a kind
        fun farKind(km: Double) = W.FAR_KIND * ln(1.0 + km / (W.KIND_KM + (bias?.radius ?: W.FAR_KM)))
        // what a little-known place loses for being far away while the word may go on, unless the
        // query names its city ("aok hof"); three letters begin the names of countless villages
        // ("Hnojné"), "Drogh" those of few; with the continent in view, nothing whose name isn't
        // complete yet is too far away
        fun farTyped(km: Double, town: Town, geo: Boolean, city: Boolean, rr: Double, imp: Double): Double {
            val unknown = 1.0 - ramp(imp, W.KNOWN, W.KNOWN_BY)
            if (kind) return when (town) {
                Town.CALLED -> ramp(km, W.FAR_KM, W.KIND_BY) * unknown
                Town.BEGUN -> ramp(km, farSpotKm, W.KIND_BY) * unknown
                // (the national library is one of the kind, however well known)
                Town.NO -> farKind(km)
            }
            return if (!ctx.lastPartial || city || (rr < 0.95 && (farSpotKm >= W.FAR_KM || geo && qlen > W.SHORT_LEN))) 0.0
            else W.FAR_TYPED * ramp(km, if (geo) W.FAR_KM else farSpotKm, 300.0) * shortName * unknown
        }
        // … and for not being of the kind asked for: a pub called "Airport Tavern"
        fun otherKind(k: String, v: String, imp: Double): Double {
            if (kindTags == null || isOne(kindTags, k, v)) return 0.0
            // (a village called like it isn't meant because its article is read a lot: Piscina, "swimming pool")
            val small = k == "place" && v !in LARGE_PLACES
            return (if (k == "building" && v == "yes") W.SOME_BUILDING else W.OTHER_KIND) *
                (1.0 - ramp(if (small) 0.0 else imp, W.KNOWN, W.KNOWN_BY))
        }
        // one of the kind counts as called just that, whatever its name: the next hospital, not the
        // one whose name begins with "Krankenhaus"
        fun oneOfKind(k: String, v: String) = !fuzzy && kindTags != null && isOne(kindTags, k, v)
        fun kindImp(k: String, v: String) = if (oneOfKind(k, v) && everyday(k, v)) W.KIND_IMP else 1.0
        // pre-selection from the records alone (they don't have the country: a region has few)
        val postcodesAt = index.rules.postcodes(ctx.query)
        val postcodes = postcodesAt.map { ctx.words.subList(it.first, it.last + 1).joinToString("") }
        val pcQuery = postcodes.isNotEmpty()
        // a shop, a doctor or an office around the map is called what was typed ("hno" in the next
        // towns); a street or a hamlet isn't enough to put off "Hnojnice"
        val calledNear = !fuzzy && found.any { (id, fl) ->
            fl.rank == 3 && index.flags(id) and F_HIDDEN == 0 &&
                kvOf(id).first.let { it != "highway" && !geographic(it) } &&
                km(index.lon(id), index.lat(id)) <= W.CALLED_KM
        }
        class Pre(var s: Double, val id: Int, val f: Found)
        val pre = found.map { (id, fl) ->
            val (k, v) = kvOf(id)
            var s = W.PRE[if (oneOfKind(k, v)) 3 else fl.rank] + W.SEL_FACTOR * wimp * kindImp(k, v) * index.importance(id)
            if (bias != null) s += W.SEL_FACTOR * (1.0 - wimp) * bias.decay(index.lon(id), index.lat(id))
            if (k != "place" || v != "city" && v != "town") {
                s -= W.SEL_FACTOR * otherKind(k, v, index.importance(id))
                // (of the kind or not: else the streets as far away would push the castle out)
                if (kind) s -= W.SEL_FACTOR * farKind(km(index.lon(id), index.lat(id)))
            }
            if (pcQuery && index.flags(id) and F_POSTCODE != 0) s += 50.0
            Pre(s, id, fl)
        }
        val preN = max(max(p.limit, 6) * W.PRE_N, 40)
        val (streets, rest) = pre.partition { it.f.hn && index.flags(it.id) and F_HAS_HN != 0 }
        // the best-known names with the typed words always stay, among them the places of exactly
        // that name (BEST_KNOWN, below): dozens of streets around the map score more here
        if (rest.size > preN) {
            rest.filter { it.f.rank == 3 && index.importance(it.id) >= W.KNOWN_FROM }
                .sortedWith(compareByDescending<Pre> { index.importance(it.id) }.thenBy { it.id })
                .take(W.BEST_KNOWN * 2).forEach { it.s += 50.0 }
        }
        val order = compareByDescending<Pre> { it.s }.thenBy { it.id }
        // half the places are for what is of the kind asked for: dozens of towns begin with "Castel"
        if (kind && rest.size > preN) {
            rest.filter { cand -> kvOf(cand.id).let { (k, v) -> oneOfKind(k, v) } }
                .sortedWith(order).take(preN / 2).forEach { it.s += 1e6 } // (more than any distance takes off)
        }
        val kept = streets.sortedWith(order).take(preN) + rest.sortedWith(order).take(preN)
        val cands = ArrayList<Cand>(preN * 2)
        val offPhrase = HashSet<Int>()
        // Places around the map often share the same address parts in every language. Fold and
        // sort them once per query, reusing the result for matching words and reranking.
        val addresses = HashMap<Address, List<String>>()
        val countries = HashMap<String, List<String>>()
        // an address: which of its streets and houses are in the town typed
        val postcodeWords = postcodesAt.flatMapTo(HashSet()) { ctx.words.subList(it.first, it.last + 1) }
        val inTown = if (fuzzy || readings.isEmpty()) {
            null
        } else {
            val typed = readings.map { r -> r.third.filter { it !in postcodeWords } }
            TypedTown(index, typed, readings.map { it.second }, postcodes, ctx.same) { info ->
                addresses.getOrPut(Address(info)) { terms(info) }
            }
        }
        for (pr in kept) {
            val id = pr.id
            val fl = pr.f
            var lon = index.lon(id)
            var lat = index.lat(id)
            val b = p.bbox
            if (b != null && (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3])) continue
            val info = index.info(id)?.let { if (codes) it else it.withoutCodes() }
                ?.let { if (fuzzy) it.onlyTypedRight(ctx.words) else it } ?: continue
            val (k, v) = kvOf(id)
            if (!tagsPass(p.tags, k, v)) continue
            // (the code may be a word of an address elsewhere: French "de")
            if (ctx.country != null && !info.countryCode.equals(ctx.country, ignoreCase = true)) continue
            // (a house's street is this document)
            if (ctx.phrases.isNotEmpty()) {
                val names = info.names.values.map { " " + normPhrase(it) + " " }
                if (!ctx.phrases.all { alt -> alt.any { ph -> names.any { it.contains(ph) } } }) {
                    offPhrase += id
                    continue
                }
            }
            val nameWords = wordSet(info.names.values)
            val ctxWords = wordSet(info.street?.values.orEmpty())
            val terms = addresses.getOrPut(Address(info)) { terms(info) }
            // each once: a municipality called like its county explains one "Utrecht" of "Dorpsstraat 5, Utrecht,
            // Utrecht", as in the town itself
            val once = if (info.around.isEmpty()) terms else terms.distinct()
            val country = countries.getOrPut(info.countryCode) { countryNames(info.countryCode, p.lang) }
            for (t in terms) if (' ' in t) ctxWords.addAll(t.split(' ')) else ctxWords += t
            // in other words ("st" for "saint") the names on the map decide when they have them all:
            // "Rue Saint-Antoine", officially "rue St. Antoinne"
            val byShown = if (!fuzzy && ctx.same.isNotEmpty() && ("short" in info.names || "official" in info.names)) {
                val shown = wordSet((info.names - "short" - "official").values)
                matches(ctx.words, ctx.same, ctx.lastPartial, shown, ctxWords, false).takeIf { Match.NONE !in it.first }
            } else {
                null
            }
            val (m, corrected) = byShown ?: matches(ctx.words, ctx.same, ctx.lastPartial, nameWords, ctxWords, fuzzy)
            if (fl.joined && readings.none { (_, hn, _) -> hasAddition(hn) && findHn(id, hn) != null }) continue
            val q = when {
                corrected == ctx.words -> query
                // reranked as written in the name ("bd" in "Boulevard …")
                !fuzzy -> query.with(corrected.joinToString(" "))
                // (a house number typed is no typo of a postcode)
                fl.hn -> query.with(corrected.mapIndexed { i, w -> if (hnWanted.any { it.first == i }) ctx.words[i] else w }.joinToString(" "))
                else -> query
            }
            val qq = " ${q.norm} "
            val cov = coverage(m, ctx.lastPartial)
            val textSel = idf.score(m, ctx.lastPartial)
            val done = max(m.size - ctx.typing, 0)
            val textDone = idf.score(m.subList(0, done), false)
            val imp = index.importance(id)
            val flags = index.flags(id)
            val hidden = flags and F_HIDDEN != 0
            // an exact house number on this street: the address as its own candidate, for each
            // number typed that the street has ("Rue du 9 mai 1944 50B": 50B, not only 9), its
            // first reading the street has ("12 a": 12a, not 12 too)
            val slips = if (fuzzy && fl.hn) slips(ctx.words, m, hnWanted, ctx.lastPartial) else 0
            if (slips != null && fl.hn && flags and F_HAS_HN != 0 && info.housenumbers > 0) {
                val less = W.SLIP * slips
                // the street's whole name is in the query: in the selection as much as a city
                // named in it, so that "Rue de Strassen 14" isn't crowded out by the numbers 14
                // of the town of Strassen ("Rue de la Chapelle 14, Strassen")
                val wholeStreet = wholeName(info.names, qq)
                val streetSel = if (wholeStreet) W.SEL_CITY else 0.0
                // each with its reading, the first that found it
                val his = java.util.TreeMap<Int, Int>()
                val done = HashSet<Int>()
                for ((reading, wanted) in hnWanted.withIndex()) {
                    val (n, want) = wanted
                    if (n in done) continue
                    his.putIfAbsent(findHn(id, want) ?: continue, reading)
                    done += n
                }
                // a number typed that the street has no house of its own for: the range that
                // covers it ("8B": the house "8A-8C"), after every reading as written ("12 a":
                // the street's 12, not the "10-14" that covers 12a)
                val twoNumbers = index.rules.twoNumbers(info.countryCode.lowercase())
                for ((reading, wanted) in hnWanted.withIndex()) {
                    val (n, want) = wanted
                    if (n in done) continue
                    val two = if (twoNumbers) findHnOfTwo(id, want) else null
                    his.putIfAbsent(two ?: findHnRange(id, want) ?: continue, reading)
                    done += n
                }
                // (a conscription number, "1234/12", says nothing about the street)
                val has = hnWanted.indices.filterTo(HashSet()) { hnWanted[it].first in done }
                if (has.size < hnWanted.size) inTown?.lacks(id, info.names, qq, has, if (twoNumbers) 0 else highestHn(id))
                for ((i, reading) in his) {
                    val h = index.housenumbers(id)[i]
                    val pc = index.postcodeText(h.postcode)
                    // typed with a Latin letter for the Cyrillic or Greek one
                    val latinNumber = latin(h.text)?.let(::normPhrase)?.takeIf { qq.contains(" $it ") }
                    val shown = View(
                        housenumber = latinNumber ?: normPhrase(h.text),
                        street = localized(info.names, p.lang, true)?.let(::normPhrase),
                        terms = if (pc == null) once else once + listOf(normPhrase(pc), normPostcode(pc)),
                        countryCode = info.countryCode.lowercase(),
                        countryNames = country,
                        importance = imp,
                    )
                    val (rr, vw) = rerankStreet(q, shown, info.names)
                    val streetName = vw.street.orEmpty()
                    val hkey = "$streetName ${vw.housenumber.orEmpty()}"
                    val own = listOfNotNull(index.part(h.locality), index.part(h.district))
                    val around = townsAround(info, terms, q, streetName)
                    val hcity = when {
                        cityNamed(info, q, streetName) || own.any { namesInQuery(it.values, q, streetName) } -> Named.TOWN
                        around.isEmpty() -> null
                        // a street called like its village, and the municipality: the whole address
                        // ("Kremsbrücke 2 Krems in Kärnten")
                        wholeStreet && cityNamed(info, q, "") -> Named.TOWN
                        else -> Named.AROUND
                    }
                    inTown?.house(Target(id, i), h, reading, info, wholeStreet, own, around)
                    val himp = W.HN_IMP * imp
                    val tx = idf.nameWord.take(max(ctx.words.size - ctx.typing, 0)).sum()
                    val away = km(h.lon, h.lat)
                    cands += Cand(
                        Target(id, i), h.lon, h.lat, himp, 1.0, tx, rr,
                        sel(allWords, rr, himp, h.lon, h.lat, false) + W.ADDR * W.SEL_FACTOR + streetSel - W.SEL_RERANK * less -
                            W.SEL_FACTOR * border(away, abroad(info), h.lon, h.lat, himp),
                        all = true, other = false, group = null, city = hcity, key = hkey, km = away, abroad = abroad(info),
                        less = less + farTyped(away, Town.NO, true, hcity != null, rr, himp),
                    )
                }
            }
            if (fl.hn && flags and F_HAS_HN == 0) inTown?.lacks(id, info.names, qq, emptySet(), 0)
            if (hidden || cov <= 0.0) continue
            // a street merged from several ways: the part nearest to the map view (the first of
            // equally near ones, the merged ways' before the street's own point)
            if (bias != null && info.points.isNotEmpty()) {
                val own = lon to lat
                var best = Double.POSITIVE_INFINITY
                for (j in 0..info.points.size / 2) {
                    val (plon, plat) = if (j < info.points.size / 2) info.points[2 * j] to info.points[2 * j + 1] else own
                    val d = distKm(bias.lon, bias.lat, plon, plat)
                    if (d < best) {
                        best = d
                        lon = plon
                        lat = plat
                    }
                }
            }
            val other = index.kind(id) == 8
            val vw = view(id, info, p.lang, once, country)
            val pcHit = flags and F_POSTCODE != 0 && info.names["default"]?.let { n ->
                val pc = normPostcode(n)
                ctx.words.any { it == pc } || pc in postcodes || normPostcode(ctx.words.joinToString("")).startsWith(pc)
            } == true
            val (rr0, sure0) = if (fl.sight) {
                // A whole name in other words. Keep the text score of the words actually on the map.
                (1.0 - W.SPLIT) to (1.0 - W.SPLIT)
            } else if (fuzzy && corrected != ctx.words) {
                typoRerank(ctx.words, corrected, ctx.lastPartial, info.names.values, ctxWords, vw).let { it to it }
            } else {
                val (best, seen) = if (info.street != null) rerankStreet(q, vw, info.street) else rerank(q, vw) to vw
                best to if (best < W.STRONG_NEAR || vw.others.isEmpty()) best else min(best, rerank(q, seen, parts = false))
            }
            val nameN = vw.local.orEmpty()
            val all = fl.sight || m.all { it == Match.NAME_WORD || it == Match.NAME_PREFIX || it == Match.CTX_WORD || it == Match.CTX_PREFIX }
            // (a street here only for its houses isn't shown: it ends no search)
            val forHouses = fl.hn && p.layers.isNotEmpty() && KINDS.getOrElse(index.kind(id)) { "other" } !in p.layers
            val rr = if (pcHit) rr0 + W.POSTCODE else rr0
            val sure = if (pcHit) sure0 + W.POSTCODE else sure0
            val starts = q.norm.isNotEmpty() && (listOfNotNull(vw.name) + vw.secondary + vw.others + vw.old).any { it.startsWith(q.norm) }
            val away = km(lon, lat)
            // then a village or a sight whose name only begins so is as far away as a shop would be
            val begins = !fuzzy && m.lastOrNull() == Match.NAME_PREFIX
            // (the city also when it is in its own name: "IHK Ulm")
            val there = cityNamed(info, q, "") || townsAround(info, terms, q, "").isNotEmpty()
            // (not one a typo leads to, "parks" to Paris, nor by a name that isn't shown: Tübingen is a
            // "Universitätsstadt")
            val town = when {
                fuzzy || k != "place" -> Town.NO
                rr >= 0.95 && (v == "city" || v == "town") -> Town.CALLED
                (v == "city" || v == "town") && vw.name?.startsWith(q.norm) == true -> Town.BEGUN
                else -> Town.NO
            }
            // (a town shown by that name isn't too much either: near, and a larger one at home when asked for
            // what is meant anywhere)
            val named = town == Town.CALLED && vw.name == q.norm
            // (as far away as one of the kind would be: Radnice in Czechia isn't nearer than the next "radnice")
            val farTown = if (kind && town == Town.CALLED) farKind(away) * (1.0 - ramp(imp, W.KNOWN, W.KNOWN_BY)) else 0.0
            val unlike = (otherKind(k, v, imp) + farTown) * when {
                !named -> 1.0
                bias == null && imp >= W.KIND_TOWN && !abroad(info) -> 0.0
                else -> ramp(away, 50.0, 50.0)
            }
            val alike = oneOfKind(k, v)
            val called = if (alike) 1.0 else rr
            val asCalled = farTyped(away, town, geographic(k) && !begins, there, rr, imp) + unlike
            val far = if (calledNear) asCalled else farTyped(away, town, geographic(k), there, rr, imp) + unlike
            // (after farTyped, which asks how well known it is)
            val weighed = imp * kindImp(k, v)
            cands += Cand(
                Target(id), lon, lat, weighed, cov, textDone, rr,
                sel(textSel, called, weighed, lon, lat, other) + (if (starts || alike) W.SEL_START else 0.0) + (if (called >= 0.95) W.SEL_EXACT else 0.0) -
                    W.SEL_FACTOR * (border(away, abroad(info), lon, lat, weighed) + far),
                all = all && !forHouses, other = other,
                group = featureClass(info.osm, k)?.let { c -> info.names["default"]?.let { nameN to c } },
                city = when {
                    cityNamed(info, q, nameN) -> Named.TOWN
                    townsAround(info, terms, q, nameN).isNotEmpty() -> Named.AROUND
                    else -> null
                },
                key = nameN,
                km = away,
                abroad = abroad(info),
                less = far,
                called = called,
                ifCalled = asCalled - far,
                sure = sure,
                // (F_STREET is also a bus stop's: everything OSM has as highway=*)
                street = if (KINDS.getOrNull(index.kind(id)) == "street") wholeName(info.names, qq) else null,
                what = if (KINDS.getOrNull(index.kind(id)) == "street") "street" else sortOf(k, v),
                lies = lies(id, info, k, v),
            )
        }
        for (c in cands) {
            c.sel += when (c.city) {
                Named.TOWN -> W.SEL_CITY
                Named.AROUND -> W.SEL_CITY_AROUND
                null -> 0.0
            }
        }
        // houses of other towns, whose district has the name of the town typed, after the street there
        val bestFirst = compareByDescending<Cand> { it.sel }.thenBy { it.target }
        val (before, look) = inTown?.before(cands.filter { it.target.isHn }.minWithOrNull(bestFirst)?.target) ?: (Before() to null)
        val strong = cands.any { c -> c.target.isHn || (c.all && c.sure >= W.STRONG) }
        // near the map (anywhere without location bias): an address, or a fair name match
        val near = cands.any { c ->
            (c.target.isHn || (c.all && c.sure >= W.STRONG_NEAR)) && (bias == null || bias.decay(c.lon, c.lat) >= 0.5)
        }
        val here = cands.filter { it.street != null && (bias == null || bias.decay(it.lon, it.lat) >= 0.5) }
        val streetsHere = here.filter { it.street == true }.mapTo(HashSet()) { it.target }
        cands.sortWith(bestFirst)
        val ext = if (qlen <= W.SHORT_LEN) W.EXT_SHORT else W.EXT
        val impFactor = if (bias != null && ctx.lastPartial && qlen <= W.PREFIX_LEN) W.IMP_PREFIX else 1.0
        var keep = max(((max(p.limit, 6).toDouble()) * ext).roundToInt(), p.limit)
        // the best-known places of exactly that name are ranked whatever is around the map
        val known = cands.indices.filter { cands[it].rr >= 0.95 && cands[it].imp >= W.KNOWN_FROM }
            .sortedWith(compareByDescending<Int> { cands[it].imp }.thenBy { it }).take(W.BEST_KNOWN).toMutableSet()
        // … and the best street of the town typed, in addition to the others
        val street = cands.indexOfFirst { !it.target.isHn && it.target.doc in before.streets }
        if (street >= 0 && known.add(street) && street >= keep) keep++
        val head = min(keep, cands.size)
        // to the front: the last ones of the head become the first of the reserve
        for (i in known.sorted()) java.util.Collections.rotate(cands.subList(0, i + 1), 1)
        while (cands.size > keep + p.limit * W.RESERVE) cands.removeAt(cands.size - 1)
        // a street name typed in full: its streets share the highest importance among them
        if (p.zoom >= 13 && !fuzzy && bias != null) {
            val best = HashMap<String, Double>()
            for (c in cands) if (c.rr >= 0.95 && c.group?.second == "highway") {
                best[c.group.first] = max(best[c.group.first] ?: 0.0, c.imp)
            }
            for (c in cands) if (c.rr >= 0.95 && bias.score(c.lon, c.lat) >= W.STREET_GROUP && c.group?.second == "highway") {
                best[c.group.first]?.let { c.imp = it }
            }
        }
        // same name and sort in the named city: proximity decides
        run {
            val best = HashMap<Pair<String, String>, Double>()
            for (c in cands) if (c.city != null && !c.target.isHn && c.key.isNotEmpty()) best.merge(c.key to c.what, c.imp, ::max)
            for (c in cands) if (c.city != null && !c.target.isHn) best[c.key to c.what]?.let { c.imp = it }
        }
        // a named place whose name is the address before the bare house at that address
        val shadowed = HashSet<Int>()
        if (cands.any { it.target.isHn }) {
            val named = cands.filter { !it.target.isHn }.map { Triple(normPhrase(it.key), it.lon, it.lat) }
            for ((i, c) in cands.withIndex()) {
                if (!c.target.isHn) continue
                val k = normPhrase(c.key)
                if (named.any { (n, lon, lat) -> n == k && distKm(lon, lat, c.lon, c.lat) < 0.2 }) shadowed += i
            }
        }
        val maxCov = max(cands.take(head).maxOfOrNull { it.cov } ?: 0.0, 1e-9)
        val maxTx = max(cands.take(head).maxOfOrNull { it.tx } ?: 0.0, 1e-9)
        val hits = cands.mapIndexed { rank, c ->
            val text = W.TEXT * c.cov / maxCov + W.TEXT_IDF * c.tx / maxTx +
                (if (c.called >= 0.95 && c.target != Target(0, 0)) W.TEXT_EXACT else 0.0)
            val loc = bias?.score(c.lon, c.lat) ?: 0.0
            val addr = when {
                !c.target.isHn -> 0.0
                rank in shadowed -> -0.05
                else -> W.ADDR
            }
            val city = when (c.city) {
                Named.TOWN -> W.CITY
                Named.AROUND -> W.CITY_AROUND
                null -> 0.0
            }
            val imp = if (c.called >= 0.95) c.imp else c.imp * impFactor
            val kind = if (short && !c.other) W.SHORT_FINAL else 0.0
            val away = border(c.km, c.abroad, c.lon, c.lat, c.imp) + c.less
            val s = text + c.called + imp + loc + addr + kind + city - away - if (rank >= head) 100.0 + rank else 0.0
            Hit(c.target, s, c.lon, c.lat, c.ifCalled)
        }.sortedWith(compareByDescending<Hit> { it.score }.thenBy { it.target })
        return Scored(townFirst(streetFirst(hits, before), cands), strong, near, calledNear, streetsHere, offPhrase, look)
    }

    /**
     * A county, state or country and a town or part of one in it are two places, whatever their names.
     * (search.rs `town_in_area`)
     */
    private fun townInArea(areaKind: Int, area: DoubleArray?, townKind: Int, town: DoubleArray?): Boolean {
        fun wide(kind: Int) = KINDS.getOrNull(kind).let { it == "county" || it == "state" || it == "country" }
        fun size(e: DoubleArray?) = if (e == null) 0.0 else (e[2] - e[0]) * (e[1] - e[3])
        val settled = KINDS.getOrNull(townKind).let { it == "city" || it == "district" || it == "locality" }
        return wide(areaKind) && settled && size(area) > 2.0 * size(town)
    }

    /** Dedupe (Photon's StreetDupesRemover and same objects), layer filter, limit. */
    private fun finish(p: SearchParams, hits: List<Hit>): List<Hit> {
        class Kept(val cls: String, val name: String, val lon: Double, val lat: Double, val extent: DoubleArray?, val target: Target, val kind: Int)
        val kept = ArrayList<Kept>()
        val seenKeys = HashSet<String>()
        val seen = HashSet<Pair<Int, Long>>()
        val seenOsm = HashMap<String, Triple<Int, Int, Double>>()
        val out = ArrayList<Hit>()
        for (h in hits) {
            val key = if (!h.target.isHn) {
                0 to h.target.doc.toLong()
            } else {
                val hn = index.housenumbers(h.target.doc).getOrNull(h.target.hn)
                if (hn != null && hn.place >= 0) 0 to hn.place.toLong() else 1 to ((h.target.doc.toLong() shl 20) or h.target.hn.toLong())
            }
            if (!seen.add(key)) continue
            if (!h.target.isHn) {
                val id = h.target.doc
                val info = index.info(id) ?: continue
                if (info.osm.isNotEmpty()) {
                    val s = seenOsm[info.osm]
                    if (s != null) {
                        val (at, other, score) = s
                        if (abs(score - h.score) < 1e-9 && id > other && out.getOrNull(at)?.target == Target(other)) {
                            out[at] = h
                            seenOsm[info.osm] = Triple(at, id, score)
                            kept.removeAll { it.target == Target(other) }
                        }
                        continue
                    }
                    seenOsm[info.osm] = Triple(out.size, id, h.score)
                }
                if (p.layers.isNotEmpty() && KINDS.getOrElse(index.kind(id)) { "other" } !in p.layers) continue
                if (p.dedupe && (info.osm.startsWith('W') || info.osm.startsWith('R'))) {
                    val cls = featureClass(info.osm, kvOf(id).first)
                    val kind = index.kind(id)
                    val name = info.names["default"]?.let(::normPhrase)
                    if (cls != null && name != null) {
                        val dup = kept.any { k ->
                            k.cls == cls && k.name == name &&
                                !townInArea(k.kind, k.extent, kind, info.extent) && !townInArea(kind, info.extent, k.kind, k.extent) &&
                                (distKm(k.lon, k.lat, h.lon, h.lat) <= W.DUPES || nearExtent(k.extent, h.lon, h.lat) || nearExtent(info.extent, k.lon, k.lat))
                        }
                        if (dup) continue
                        kept += Kept(cls, name, h.lon, h.lat, info.extent, h.target, kind)
                    }
                }
                if (p.dedupe && index.flags(id) and F_STREET != 0) {
                    info.names["default"]?.let { name ->
                        val cc = info.countryCode
                        var pc = info.postcode.orEmpty()
                        if (cc == "NL") pc = pc.substringBefore(' ')
                        if (!seenKeys.add("${kvOf(id).second}:$pc:$name:$cc")) continue
                    }
                }
            } else if (p.layers.isNotEmpty() && "house" !in p.layers) {
                continue
            }
            out += h
            if (out.size >= p.limit) break
        }
        return out
    }

    // ---- reverse -------------------------------------------------------------------------------

    /** The `k` nearest items seen so far. */
    private class TopK<T>(k: Int) {
        private val k = max(k, 1)
        private val items = ArrayList<Pair<Double, T>>()
        fun bound(): Double = if (items.size < k) Double.POSITIVE_INFINITY else items.last().first
        fun push(d: Double, item: T) {
            if (d >= bound()) return
            var i = items.size
            while (i > 0 && items[i - 1].first > d) i--
            items.add(i, d to item)
            if (items.size > k) items.removeAt(items.size - 1)
        }
        fun sorted(): List<Pair<Double, T>> = items
    }

    /** Nearest documents and house numbers within the radius (Photon's /reverse: distance order). */
    fun reverse(p: ReverseParams): List<Hit> {
        val radius = p.radius.coerceIn(0.0, MAX_RADIUS_KM)
        val houses = p.layers.isEmpty() || "house" in p.layers
        if (p.tags.any { it.kind != TagKind.EXCLUDE && it.key != "place" } || !houses) return reverseByTags(p, radius)
        val z = REV_ZOOM
        val (cx, cy) = tile(p.lon, p.lat, z)
        val cellKm = 40075.0 * cos(Math.toRadians(p.lat.coerceIn(-85.05, 85.05))) / (1L shl z).toDouble()
        val rings = min(ceil(radius / cellKm).toInt() + 1, MAX_RINGS)
        var scanned = 0
        val best = TopK<Triple<Target, Double, Double>>(p.limit)
        val seenDocs = HashSet<Int>()
        val seenStreets = HashSet<Int>()
        val maxXY = (1 shl z) - 1
        for (ring in 0..rings) {
            val ringMin = max(ring - 1, 0) * cellKm
            if (ringMin > radius || ringMin > best.bound() || scanned > MAX_SCAN) break
            val x0 = cx - ring
            val x1 = cx + ring
            val y0 = cy - ring
            val y1 = cy + ring
            for (x in max(x0, 0)..min(x1, maxXY)) {
                val spans = if (x == x0 || x == x1) listOf(y0 to y1) else listOf(y0 to y0, y1 to y1)
                for ((ya0, yb0) in spans) {
                    val ya = max(ya0, 0)
                    val yb = min(yb0, maxXY)
                    if (ya > yb) continue
                    for ((docs, streets) in index.revColumn(x, ya, yb)) {
                        for (id in docs) {
                            if (!seenDocs.add(id)) continue
                            scanned++
                            if (p.tags.isNotEmpty() || p.layers.isNotEmpty()) {
                                val (k, v) = kvOf(id)
                                if (!tagsPass(p.tags, k, v)) continue
                                if (p.layers.isNotEmpty() && KINDS.getOrElse(index.kind(id)) { "other" } !in p.layers) continue
                            }
                            if (!extrasPass(id, p.extra)) continue
                            // its point, and the points of the other ways of a merged street
                            var lon = index.lon(id)
                            var lat = index.lat(id)
                            var d = distKm(p.lon, p.lat, lon, lat)
                            if (index.flags(id) and F_STREET != 0) {
                                val pts = index.info(id)?.points ?: DoubleArray(0)
                                for (j in 0 until pts.size / 2) {
                                    val dj = distKm(p.lon, p.lat, pts[2 * j], pts[2 * j + 1])
                                    if (dj < d) {
                                        d = dj
                                        lon = pts[2 * j]
                                        lat = pts[2 * j + 1]
                                    }
                                }
                            }
                            if (d > radius || d >= best.bound()) continue
                            best.push(d, Triple(Target(id), lon, lat))
                        }
                        // (house numbers have no extra tags)
                        if (houses && p.extra.isEmpty() && (p.tags.isEmpty() || tagsPass(p.tags, "place", "house"))) {
                            for (s in streets) {
                                if (!seenStreets.add(s)) continue
                                for ((i, h) in index.housenumbers(s).withIndex()) {
                                    // a named place's number: the place has its own point
                                    if (h.place >= 0 || h.named) continue
                                    scanned++
                                    val d = distKm(p.lon, p.lat, h.lon, h.lat)
                                    if (d > radius || d >= best.bound()) continue
                                    best.push(d, Triple(Target(s, i), h.lon, h.lat))
                                }
                            }
                        }
                    }
                }
            }
        }
        return best.sorted().map { (d, t) -> Hit(t.first, -d, t.second, t.third) }
    }

    /**
     * The document of an OSM object ("N123") near a point (the place card of a place from the
     * map or the server: its details from the index), or null.
     */
    fun findOsm(osm: String, lon: Double, lat: Double): Int? {
        val (cx, cy) = tile(lon, lat, REV_ZOOM)
        // a place found by search is at its document's point: those first, by their records
        // alone; the details (a JSON decode each) only of what is there, then of the rest
        val near = 1e-5
        for (exact in listOf(true, false)) {
            for (ring in 0..2) {
                for (x in cx - ring..cx + ring) {
                    val ys = if (x == cx - ring || x == cx + ring) listOf(cy - ring to cy + ring) else listOf(cy - ring to cy - ring, cy + ring to cy + ring)
                    for ((y0, y1) in ys) {
                        for ((docs, _) in index.revColumn(x, max(y0, 0), y1)) {
                            for (id in docs) {
                                val there = abs(index.lon(id) - lon) < near && abs(index.lat(id) - lat) < near
                                if (there == exact && index.info(id)?.osm == osm) return id
                            }
                        }
                    }
                }
            }
        }
        return null
    }

    /** Cells for a tag query around a point: the finest level whose 3×3 or 5×5 block covers the radius. */
    private fun tagCells(lon: Double, lat: Double, radius: Double): Block {
        fun size(z: Int) = 40075.0 * cos(Math.toRadians(lat.coerceIn(-85.05, 85.05))) / (1L shl z).toDouble()
        for (z in CELL_LEVELS.reversed()) {
            if (size(z) >= radius) return cellsAroundN(lon, lat, z, 1)
            if (2.0 * size(z) >= radius) return cellsAroundN(lon, lat, z, 2)
        }
        return cellsAroundN(lon, lat, CELL_LEVELS[0], 1)
    }

    private fun reverseByTags(p: ReverseParams, radius: Double): List<Hit> {
        val includes = p.tags.filter { it.kind != TagKind.EXCLUDE }
        val block = tagCells(p.lon, p.lat, radius)
        val best = TopK<Hit>(p.limit)
        val kvs = if (includes.isEmpty()) null else includedKvs(includes)
        var n = 0
        for (id in 0 until nDocs) {
            if (n >= MAX_TAG_MATCHES) break
            if (!inBlock(id, block)) continue
            if (index.flags(id) and (F_HIDDEN or F_NO_NEARBY) != 0) continue
            if (kvs != null && !kvs[index.kv(id)]) continue
            if (p.layers.isNotEmpty() && KINDS.getOrElse(index.kind(id)) { "other" } !in p.layers) continue
            n++
            val lon = index.lon(id)
            val lat = index.lat(id)
            val d = distKm(p.lon, p.lat, lon, lat)
            if (d > radius || d >= best.bound()) continue
            val (k, v) = kvOf(id)
            if (!tagsPass(p.tags, k, v)) continue
            if (!extrasPass(id, p.extra)) continue
            best.push(d, Hit(Target(id), -d, lon, lat))
        }
        return best.sorted().map { it.second }
    }

    /** Whether the document passes every extra-tag filter (reads its details only if asked). */
    private fun extrasPass(id: Int, filters: List<ExtraFilter>): Boolean {
        if (filters.isEmpty()) return true
        val extra = index.info(id)?.extra ?: return false
        return filters.all { it.passes(extra) }
    }

    companion object {
        private const val MAX_TAG_MATCHES = 50_000
        private const val MAX_RINGS = 64
        private const val MAX_SCAN = 300_000
    }
}

/** Rust's `str` comparison: by UTF-8 bytes (house numbers are sorted that way in the index). */
internal fun compareBytes(a: String, b: String): Int {
    // UTF-8 sorts in code point order, including supplementary characters.
    var i = 0
    while (i < a.length && i < b.length) {
        val x = a.codePointAt(i)
        val y = b.codePointAt(i)
        if (x != y) return x - y
        i += Character.charCount(x)
    }
    return a.length - b.length
}

/** Ids in at least `required` of the ascending lists, ascending. */
internal fun atLeast(lists: List<IntArray>, required: Int): IntArray {
    if (lists.isEmpty() || required > lists.size) return IntArray(0)
    if (required == lists.size) {
        var acc = lists.minBy { it.size }
        for (l in lists) if (l !== acc) acc = intersect(acc, l)
        return acc
    }
    // merge the lists one by one, counting in how many each id is
    var ids = IntArray(0)
    var counts = IntArray(0)
    for (l in lists) {
        val outIds = IntArray(ids.size + l.size)
        val outCounts = IntArray(ids.size + l.size)
        var i = 0
        var j = 0
        var n = 0
        while (i < ids.size || j < l.size) {
            when {
                j >= l.size || (i < ids.size && ids[i] < l[j]) -> { outIds[n] = ids[i]; outCounts[n++] = counts[i++] }
                i >= ids.size || l[j] < ids[i] -> { outIds[n] = l[j++]; outCounts[n++] = 1 }
                else -> { outIds[n] = ids[i]; outCounts[n++] = counts[i++] + 1; j++ }
            }
        }
        ids = outIds.copyOf(n)
        counts = outCounts.copyOf(n)
    }
    val out = IntList(ids.size / 2)
    for (k in ids.indices) if (counts[k] >= required) out.add(ids[k])
    return out.toArray()
}

/**
 * One character deleted, changed, inserted or swapped with its neighbour. For a change or an
 * insertion the prefix before it stays the same, so only try letters seen there in the index.
 */
internal fun oneEditAway(w: String, lettersAfter: (String) -> IntArray): Set<String> {
    val a = w.codePoints().toArray()
    val edit = IntArray(a.size + 1)
    val out = LinkedHashSet<String>()
    out += w
    for (i in 0..a.size) {
        val letters = lettersAfter(String(a, 0, i))
        a.copyInto(edit, endIndex = i)
        if (i < a.size) {
            a.copyInto(edit, i, i + 1)
            out += String(edit, 0, a.size - 1)
            a.copyInto(edit, i, i)
            if (i + 1 < a.size && a[i] != a[i + 1]) {
                edit[i] = a[i + 1]
                edit[i + 1] = a[i]
                out += String(edit, 0, a.size)
                edit[i + 1] = a[i + 1]
            }
            for (c in letters) if (c != a[i]) {
                edit[i] = c
                out += String(edit, 0, a.size)
            }
        }
        a.copyInto(edit, i + 1, i)
        for (c in letters) {
            edit[i] = c
            out += String(edit, 0, edit.size)
        }
    }
    return out
}

/**
 * `editDistance` for one word against many: the same distance (with adjacent transpositions)
 * without allocating per word. `load` a word, then ask `within`.
 */
internal class Distance {
    private var b = IntArray(64)
    private var m = 0
    private var prev2 = IntArray(65)
    private var prev = IntArray(65)
    private var cur = IntArray(65)

    /** Loads `word` and returns its length in characters. */
    fun load(word: String): Int {
        if (b.size < word.length) b = IntArray(word.length * 2)
        var n = 0
        var i = 0
        while (i < word.length) {
            val c = word.codePointAt(i)
            b[n++] = c
            i += Character.charCount(c)
        }
        m = n
        if (prev.size < m + 1) {
            prev2 = IntArray(m * 2 + 1)
            prev = IntArray(m * 2 + 1)
            cur = IntArray(m * 2 + 1)
        }
        return m
    }

    /** `editDistance(a, word, max, prefix) != null` */
    fun within(a: IntArray, max: Int, prefix: Boolean): Boolean {
        val n = a.size
        if (!prefix && kotlin.math.abs(n - m) > max) return false
        for (j in 0..m) prev[j] = j
        for (i in 1..n) {
            cur[0] = i
            var rowMin = i
            for (j in 1..m) {
                val cost = if (a[i - 1] != b[j - 1]) 1 else 0
                var v = minOf(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
                if (i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1]) v = minOf(v, prev2[j - 2] + 1)
                cur[j] = v
                if (v < rowMin) rowMin = v
            }
            if (rowMin > max) return false
            val t = prev2
            prev2 = prev
            prev = cur
            cur = t
        }
        if (!prefix) return prev[m] <= max
        var best = prev[0]
        for (j in 1..m) if (prev[j] < best) best = prev[j]
        return best <= max
    }
}
