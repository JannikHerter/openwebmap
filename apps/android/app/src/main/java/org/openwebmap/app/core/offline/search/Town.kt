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
    own.any { words -> words.any { it.startsWith(word) } } -> Level.START
    else -> Level.NONE
}

private fun wordsOf(names: Collection<String>): Set<String> = names.flatMapTo(HashSet(), ::words)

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

/** The streets that come before houses in other towns. */
internal class Before(val streets: Set<Int> = emptySet(), val houses: Set<Target> = emptySet())

/** A street to look for in the town typed: no candidate is one. `country`: of the houses found elsewhere. */
internal data class Look(val street: List<String>, val town: List<String>, val country: String)

/**
 * What a query with a house number found, as far as the town typed matters. `readings`: the
 * query's words without its house number and postcode, per way to read it; `terms`: the words of an
 * address on every level.
 */
internal class TypedTown(
    private val index: RegionIndex,
    private val readings: List<List<String>>,
    private val postcodes: List<String>,
    private val terms: (DocInfo) -> List<String>,
) {
    /** A house with the typed number, and how its street and town explain the query's other words. */
    private class House(
        val target: Target,
        val lon: Double,
        val lat: Double,
        val postcode: String?,
        /** its number as typed (normalized) */
        val number: String,
        val reading: Int,
        /** the whole name of its street was typed */
        val whole: Boolean,
        /** per word of the reading */
        val levels: List<Level>,
    )

    private val houses = ArrayList<House>()

    /** streets without the typed number, each with the highest it has (0: not known) */
    private val lacks = ArrayList<Pair<Int, Int>>()

    /** a house has every word in its street's name, typed as a whole, or its town: nothing to do */
    private var there = false
    private val parts = HashMap<Int, Set<String>>()

    private fun part(id: Int): Set<String> = parts.getOrPut(id) { townWords(index.part(id).orEmpty(), readings) }

    /** The words of an address's town and quarters. */
    private fun own(info: DocInfo): List<Set<String>> = info.parts.take(CITY + 1).filter { it != 0 }.map(::part)

    /** A street that has the query's words, but not its house number. */
    fun lacks(street: Int, highest: Int) {
        lacks += street to highest
    }

    /** A house on a street. `number`: with its reading; `quarter`: the names of its own quarter. */
    fun house(target: Target, hn: Hn, number: Pair<Int, String>, info: DocInfo, whole: Boolean, quarter: List<Map<String, String>>) {
        if (there) return
        val own = own(info) + wordsOf(info.names.values).let(::listOf) + quarter.map { townWords(it, readings) }
        val levels = readings[number.first].map { level(it, own) }
        there = whole && levels.all { it == Level.WORD }
        val postcode = index.postcodeText(hn.postcode) ?: info.postcode
        houses += House(target, hn.lon, hn.lat, postcode, number.second, number.first, whole, levels)
    }

    private fun typedPostcode(postcode: String?) = postcode != null && normPostcode(postcode) in postcodes

    /**
     * The streets of the town typed and the houses in other towns that come after them, or the
     * street to look for. `best`: the house that ranks best.
     */
    fun before(q: RerankQuery, best: Target?): Pair<Before, Look?> {
        if (there || houses.isEmpty()) return Before() to null
        // the streets that come before houses, and the houses that are on a street of the town after all
        val pairs = ArrayList<Pair<Int, Target>>()
        val onStreet = HashSet<Target>()
        var inTown = false
        for ((id, highest) in lacks) {
            val flags = index.flags(id)
            if (flags and F_HIDDEN != 0 || flags and F_STREET == 0) continue
            val info = index.info(id) ?: continue
            val name = wordsOf(info.names.values)
            val whole = wholeName(info.names, " ${q.norm} ")
            val wide = listOf(terms(info).flatMapTo(HashSet()) { it.split(' ') })
            // by the town's name, not by that of a quarter: a hamlet called like a district isn't what
            // the district is named after
            val city = listOfNotNull(info.parts[CITY].takeIf { it != 0 }?.let(::part))
            val town = city.plusElement(name)
            val own = own(info).plusElement(name)
            val explained = readings.map { words ->
                words.map { w ->
                    level(w, own).let { if (it == Level.NONE && level(w, wide) != Level.NONE) Level.WIDE else it }
                }
            }
            val lon = index.lon(id)
            val lat = index.lat(id)
            for (h in houses) {
                val words = readings[h.reading]
                val levels = explained[h.reading]
                val contested = words.indices.filter { levels[it] > h.levels[it] && levels[it] >= Level.START }.map { words[it] }
                // ("Rue de l'Église" in the next town, not "Rue du Champ de l'Église" in this one)
                // (no street typed: "60-264 Poznań" isn't Poznańska 60)
                if (contested.isEmpty() || contested.size == words.size || h.whole && !whole ||
                    levels.indices.any { levels[it] < h.levels[it] || levels[it] == Level.NONE } ||
                    contested.any { level(it, town) == Level.NONE } ||
                    // ("Põhja pst 27a" on Põhja puiestee, not Kolde pst in the same town)
                    contested.all { level(it, city) == Level.NONE }
                ) {
                    continue
                }
                val hinfo = index.info(h.target.doc) ?: continue
                // in the same town
                if (info.parts[CITY] != 0 && info.parts[CITY] == hinfo.parts[CITY]) continue
                // "Thun" is the start of Thunstetten, but the house's district is called just that
                val district = terms(hinfo).flatMapTo(HashSet()) { it.split(' ') }
                if (contested.any { level(it, town) != Level.WORD && it in district }) continue
                if (hinfo.countryCode != info.countryCode || distKm(lon, lat, h.lon, h.lat) > DISTRICT_KM) continue
                inTown = inTown || whole && levels.all { it >= Level.START }
                // the postcode typed is the house's; the street goes on into the house's town
                val points = (info.points.toList().chunked(2) { it[0] to it[1] } + (lon to lat))
                val near = nearExtent(info.extent, h.lon, h.lat) || points.any { (x, y) -> distKm(x, y, h.lon, h.lat) < 0.3 }
                if (near) onStreet += h.target
                if (typedPostcode(h.postcode) && !typedPostcode(info.postcode) ||
                    !mayHave(highest, h.number) || districtTyped(h, hinfo, contested, own)
                ) {
                    continue
                }
                pairs += id to h.target
            }
        }
        // a house with the postcode typed is the one meant
        val done = inTown || houses.any { typedPostcode(it.postcode) }
        val (streets, after) = pairs.filter { it.second !in onStreet }.unzip()
        return Before(streets.toSet(), after.toSet()) to if (done) null else houses.find { it.target == best }?.let(::look)
    }

    /**
     * The street to look for: the words that the best house has only by its county or state are the
     * town, those of its street and town are the street.
     */
    private fun look(h: House): Look? {
        val info = index.info(h.target.doc) ?: return null
        val wide = terms(info).flatMap { it.split(' ') }
        val words = readings[h.reading]
        val street = words.indices.filter { h.levels[it] == Level.WORD }.map { words[it] }
        val town = words.indices.filter { i -> h.levels[i] != Level.WORD && wide.any { it.startsWith(words[i]) } }.map { words[it] }
        return Look(street, town, info.countryCode.lowercase()).takeIf { street.isNotEmpty() && town.isNotEmpty() }
    }

    /**
     * The query has the whole name of the house's county or state ("Landkreis Tübingen", "Uppsala
     * län"), which is more than the town's.
     */
    private fun districtTyped(h: House, info: DocInfo, contested: List<String>, town: List<Set<String>>): Boolean =
        info.parts.drop(CITY + 1).filter { it != 0 }.flatMap { index.part(it)?.values.orEmpty() }.any { name ->
            val words = normPhrase(name).split(' ')
            readings[h.reading].containsAll(words) && contested.any { it in words } && words.any { level(it, town) != Level.WORD }
        }
}
