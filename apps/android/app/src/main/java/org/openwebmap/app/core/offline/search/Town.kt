package org.openwebmap.app.core.offline.search

/*
 * Port of engine/crates/owm-search/src/town.rs: the town typed with an address, when the street
 * there lacks the house number. "Gartenstraße 17 Tübingen": OSM has no number 17 in Tübingen's
 * Gartenstraße, but there is one in Ammerbuch, whose district is called Tübingen too. The street in
 * the town typed comes before such houses.
 */

/** How well a word of the query is explained by an address. */
private enum class Level {
    NONE,

    /** only by its county, state or country */
    WIDE,

    /** a word of the street, or of its town or a part of the town, starts with it */
    START,

    /** it is one of those words */
    WORD,
}

private fun level(word: String, own: List<Set<String>>): Level = when {
    own.any { word in it } -> Level.WORD
    // (the 8 of "3 Maja 8" isn't the start of the postcode 804)
    word.all { it in '0'..'9' } -> Level.NONE
    own.any { words -> words.any { it.startsWith(word) } } -> Level.START
    else -> Level.NONE
}

private fun wordsOf(names: Collection<String>): Set<String> = names.flatMapTo(HashSet(), ::words)

/** A street's names without its former ones, which nobody sees. */
private fun today(names: Map<String, String>) = names - "old"

/** No short word like an article. */
private fun long(word: String) = word.codePointCount(0, word.length) > 3

/** Per name, its words that weren't typed, of those that `count`. */
private fun besides(
    names: Map<String, String>,
    words: List<String>,
    same: SameWords,
    count: (String) -> Boolean,
): List<List<String>> {
    val typed = words.flatMapTo(HashSet()) { same[it].orEmpty() + it }
    return names.values.flatMap { it.split(';') }.flatMap { it.split(" - ") }
        .map { n -> normPhrase(n).split(' ').filter { count(it) && it !in typed } }
}

/**
 * One of the street's names was typed as a whole, "Hauptstrasse" also as "Hauptstr.": "Wyssbach 9"
 * is a house in the hamlet of Wyssbach, not in Wyssbachstrasse.
 */
internal fun streetTyped(names: Map<String, String>, words: List<String>, same: SameWords): Boolean =
    // ("Straße 89" has more than its first word)
    besides(today(names), words + words.filter { it.endsWith("str") }.map { it + "asse" }, same) {
        long(it) || it.take(1).any { c -> c in '0'..'9' }
    }.any { it.isEmpty() }

/**
 * The street's town, quarter or postcode was typed too, not only its name and perhaps the country:
 * "Hoofdstraat Haren", but not "Rue Haute France". A word of the name typed says nothing about the town.
 */
internal fun townTyped(index: RegionIndex, info: DocInfo, typed: List<String>, same: SameWords): Boolean {
    // ("France" isn't Tremblay-en-France)
    val town = info.parts.take(CITY + 1).filter { it != 0 }
        .flatMapTo(HashSet()) { townWords(index.part(it).orEmpty(), listOf(typed)) }
    info.postcode?.let { town += words(it) + normPostcode(it) }
    // (every word typed, so not an "alt_name" like "Weg te Haren")
    val name = wordsOf(today(info.names).filter { (k, n) -> besides(mapOf(k to n), typed, same) { true }.any { it.isEmpty() } }.values)
    // (still typing: "Hare", but "FR" isn't Frévent)
    fun begins(word: String) = long(word) && town.any { it.startsWith(word) }
    fun of(words: Set<String>, word: String) = (same[word].orEmpty() + word).any { it in words }
    return typed.any { (of(town, it) || begins(it)) && !of(name, it) }
}

/**
 * The words of a town's names, of those whose first word was typed: "Frankfurt" is Frankfurt am
 * Main, but "Baza" isn't Cortes de Baza.
 */
internal fun townWords(names: Map<String, String>, typed: List<List<String>>): Set<String> =
    names.values.flatMap { it.split(';', '/') }.flatMap { it.split(" - ") }.map(::words)
        .filter { name -> name.isNotEmpty() && typed.any { r -> r.any { name[0].startsWith(it) } } }
        .flatMapTo(HashSet()) { it }

/** The town of a district is in it or next to it. A namesake farther away is another town. */
private const val DISTRICT_KM = 150.0

/** `DocInfo.parts`: locality, district, city. */
private const val CITY = 2

/**
 * A street mapped with the highest number `highest` doesn't end before the number `typed`. (A
 * village's houses may have the address of the bigger town next to it: number 88 isn't in the
 * town's street that ends at 12.)
 */
internal fun mayHave(highest: Int, typed: String): Boolean {
    val n = typed.takeWhile { it in '0'..'9' }.toLongOrNull() ?: return true
    return highest == 0 || n <= highest + 20 || n <= highest + highest / 2
}

/** One of a street's names is in the query (normalized, between spaces) as a whole. */
internal fun wholeName(names: Map<String, String>, query: String): Boolean =
    names.values.flatMap { it.split(';') }.flatMap { it.split(" - ") }
        .map(::normPhrase).any { it.isNotEmpty() && query.contains(" $it ") }

/**
 * The streets that come before houses in other towns. `unlike`: a street, and houses on streets of
 * another name: "Alte Schulstraße 9" for "Schulstr. 9".
 */
internal class Before(
    val streets: Set<Int> = emptySet(),
    val houses: Set<Target> = emptySet(),
    val unlike: Set<Pair<Int, Target>> = emptySet(),
)

/** A street to look for in the town typed: no candidate is one. `country`: of the houses found elsewhere. */
internal data class Look(val street: List<String>, val town: List<String>, val country: String)

/**
 * What a query with a house number found, as far as the town typed matters. `readings`: the
 * query's words without its house number and postcode, per way to read it, and the `numbers`; `same`:
 * other ways to write some of the words ("avda": "avenida"); `terms`: the words of an address on every
 * level.
 */
internal class TypedTown(
    private val index: RegionIndex,
    private val readings: List<List<String>>,
    private val numbers: List<String>,
    private val postcodes: List<String>,
    private val same: SameWords,
    private val terms: (DocInfo) -> List<String>,
) {
    /** A house with the typed number, and how its street and town explain the query's other words. */
    private class House(
        val target: Target,
        val lon: Double,
        val lat: Double,
        val postcode: String?,
        val reading: Int,
        /** the whole name of its street was typed */
        val whole: Boolean,
        /** the words of its street's names */
        val name: Set<String>,
        /** `besides` of its street */
        val besides: List<List<String>>,
        /** per word of the reading */
        val levels: List<Level>,
    )

    private val houses = ArrayList<House>()

    /**
     * A street without a typed number: the readings whose number it has, whether one of its names was
     * typed as a whole, and the highest number it has (0: not known).
     */
    private class Lacks(val id: Int, val has: Set<Int>, val whole: Boolean, val highest: Int)

    private val lacks = ArrayList<Lacks>()

    /** a house has every word in its street's name, typed as a whole, or its town: nothing to do */
    private var there = false
    private val parts = HashMap<Int, Set<String>>()

    private fun part(id: Int): Set<String> = parts.getOrPut(id) { townWords(index.part(id).orEmpty(), readings) }

    /** The words of an address's town and quarters. */
    private fun own(info: DocInfo): List<Set<String>> = info.parts.take(CITY + 1).filter { it != 0 }.map(::part)

    /** A street that has the query's words, but not a house number typed, or only as others read it. */
    fun lacks(street: Int, names: Map<String, String>, query: String, has: Set<Int>, highest: Int) {
        lacks += Lacks(street, has, wholeName(today(names), query), highest)
    }

    /** `level` of a word of the query, in any way to write it. */
    private fun levelOf(word: String, own: List<Set<String>>): Level =
        (same[word].orEmpty() + word).maxOf { level(it, own) }

    /**
     * Per name of a street, what it has besides the words of a reading and short ones like articles:
     * nothing of "Calle de la Cruz" for "Calle Cruz", but the last word of "Calle Cruz de Alcaravaca".
     */
    private fun besides(names: Map<String, String>, reading: Int) = besides(names, readings[reading], same, ::long)

    /**
     * A house on a street. `quarter`: the names of its own quarter. `around`: the municipality typed, if the house is in
     * a village of it. That is no other town, but the town's street still comes before houses that are in one
     * ("Kalverstraat 1 Utrecht": De Meern, a village of Utrecht, then Utrecht's street, then Loosdrecht in the province).
     */
    fun house(
        target: Target,
        hn: Hn,
        reading: Int,
        info: DocInfo,
        whole: Boolean,
        quarter: List<Map<String, String>>,
        around: List<String>,
    ) {
        if (there) return
        val own = own(info) + wordsOf(info.names.values).let(::listOf) + quarter.map { townWords(it, readings) }
        there = whole && readings[reading].all { levelOf(it, own) == Level.WORD }
        val orAround = own.plusElement(wordsOf(around))
        val levels = readings[reading].map { levelOf(it, orAround) }
        val postcode = index.postcodeText(hn.postcode) ?: info.postcode
        val names = today(info.names)
        houses += House(target, hn.lon, hn.lat, postcode, reading, whole, wordsOf(names.values), besides(names, reading), levels)
    }

    private fun typedPostcode(postcode: String?) = postcode != null && normPostcode(postcode) in postcodes

    /**
     * The streets of the town typed and the houses in other towns that come after them, or the
     * street to look for. `best`: the house that ranks best.
     */
    fun before(best: Target?): Pair<Before, Look?> {
        if (there || houses.isEmpty()) return Before() to null
        // the streets that come before houses, and the houses that are on a street of the town after all
        val pairs = ArrayList<Pair<Int, Target>>()
        val onStreet = HashSet<Target>()
        // "3 Maja 3" for "3 Maja 8", in any town: after the street if that comes before others
        val misread = ArrayList<Pair<Int, Target>>()
        val unlike = HashSet<Pair<Int, Target>>()
        fun differs(besides: List<List<String>>, name: Set<String>) = besides.all { n -> n.any { it !in name } }
        var inTown = false
        for (street in lacks) {
            val id = street.id
            val flags = index.flags(id)
            if (flags and F_HIDDEN != 0 || flags and F_STREET == 0) continue
            val info = index.info(id) ?: continue
            val name = wordsOf(today(info.names).values)
            val wide = listOf(terms(info).flatMapTo(HashSet()) { it.split(' ') })
            // by the town's name, not by that of a quarter: a hamlet called like a district isn't what
            // the district is named after
            val city = listOfNotNull(info.parts[CITY].takeIf { it != 0 }?.let(::part))
            val town = city.plusElement(name)
            val own = own(info).plusElement(name)
            val explained = readings.map { words ->
                words.map { w ->
                    levelOf(w, own).let { if (it == Level.NONE && levelOf(w, wide) != Level.NONE) Level.WIDE else it }
                }
            }
            // (of "3 Maja 8" the 8 is left when 3 is read as the number)
            val lacking = readings.indices.filter { it !in street.has && Level.NONE !in explained[it] }
            if (lacking.isEmpty()) continue
            val besides = readings.indices.map { besides(today(info.names), it) }
            val mayHave = lacking.any { mayHave(street.highest, numbers[it]) }
            val lon = index.lon(id)
            val lat = index.lat(id)
            for (h in houses) {
                val words = readings[h.reading]
                val levels = explained[h.reading]
                val left = Level.NONE in levels
                if (h.reading in street.has && !left) continue
                // ("Rue de l'Église" in the next town, not "Rue du Champ de l'Église" in this one)
                if (!h.whole && differs(h.besides, name)) unlike += id to h.target
                val other = !street.whole && (h.whole || differs(besides[h.reading], h.name))
                if (other || levels.indices.any { levels[it] < h.levels[it] }) continue
                if (left) {
                    misread += id to h.target
                    continue
                }
                val contested = words.indices.filter { levels[it] > h.levels[it] && levels[it] >= Level.START }.map { words[it] }
                // (no street typed: "60-264 Poznań" isn't Poznańska 60)
                if (contested.isEmpty() || contested.size == words.size ||
                    contested.any { levelOf(it, town) == Level.NONE } ||
                    // ("Põhja pst 27a" on Põhja puiestee, not Kolde pst in the same town)
                    contested.all { levelOf(it, city) == Level.NONE }
                ) {
                    continue
                }
                val hinfo = index.info(h.target.doc) ?: continue
                // in the same town
                if (info.parts[CITY] != 0 && info.parts[CITY] == hinfo.parts[CITY]) continue
                // "Thun" is the start of Thunstetten, but the house's district is called just that
                val district = terms(hinfo).flatMapTo(HashSet()) { it.split(' ') }
                if (contested.any { levelOf(it, town) != Level.WORD && it in district }) continue
                if (hinfo.countryCode != info.countryCode || distKm(lon, lat, h.lon, h.lat) > DISTRICT_KM) continue
                inTown = inTown || street.whole && levels.all { it >= Level.START }
                // the postcode typed is the house's; the street goes on into the house's town
                val points = (info.points.toList().chunked(2) { it[0] to it[1] } + (lon to lat))
                val near = nearExtent(info.extent, h.lon, h.lat) || points.any { (x, y) -> distKm(x, y, h.lon, h.lat) < 0.3 }
                if (near) onStreet += h.target
                if (typedPostcode(h.postcode) && !typedPostcode(info.postcode) ||
                    !mayHave || districtTyped(h, hinfo, contested, own)
                ) {
                    continue
                }
                pairs += id to h.target
            }
        }
        // a house with the postcode typed is the one meant
        val done = inTown || houses.any { typedPostcode(it.postcode) }
        val (first, after) = pairs.filter { it.second !in onStreet }.unzip()
        val streets = first.toSet()
        val behind = after.toSet() + misread.filter { it.first in streets }.map { it.second }
        return Before(streets, behind, unlike) to if (done) null else houses.find { it.target == best }?.let(::look)
    }

    /**
     * The street to look for: the words that the best house has only by its county or state are the
     * town, those of its street and town are the street (also as the start of a word, "Lindenstr.",
     * unless its district has the whole word).
     */
    private fun look(h: House): Look? {
        val info = index.info(h.target.doc) ?: return null
        val wide = terms(info).flatMap { it.split(' ') }
        val words = readings[h.reading]
        val country = wordsOf(index.countries[info.countryCode.lowercase()].orEmpty().values)
        val (ofStreet, others) = words.indices.partition {
            h.levels[it] == Level.WORD || h.levels[it] == Level.START && words[it] !in wide
        }
        val street = ofStreet.map { words[it] }
        val town = others.map { words[it] }.filter { w -> w !in country && wide.any { it.startsWith(w) } }
        return Look(street, town, info.countryCode.lowercase()).takeIf { street.isNotEmpty() && town.isNotEmpty() }
    }

    /**
     * The query has the whole name of the house's county or state ("Landkreis Tübingen", "Uppsala
     * län"), which is more than the town's.
     */
    private fun districtTyped(h: House, info: DocInfo, contested: List<String>, town: List<Set<String>>): Boolean =
        info.parts.drop(CITY + 1).filter { it != 0 }.flatMap { index.part(it)?.values.orEmpty() }.any { name ->
            val words = normPhrase(name).split(' ')
            readings[h.reading].containsAll(words) && contested.any { it in words } && words.any { levelOf(it, town) != Level.WORD }
        }
}
