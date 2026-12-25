package org.openwebmap.app.core.model

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import java.text.Normalizer
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.min

/*
 * Order and filters of the "nearby" list from what OSM says about the places: a port of the web
 * app's ui/nearbyRank.ts (change both).
 *
 * - Relevance: a notable place (a Wikidata item, a Wikipedia article, a photo, hotel stars) a bit
 *   further away comes before a plain one next door. Only for the kinds of place people choose
 *   between (restaurants, sights: `Category.ranked`); a pharmacy is wanted nearest first.
 * - Filters: chips made from the tags the results have (cuisine, vegan, outdoor seating …).
 */

/** Tags that show a place is looked after by mappers (and likely still there as mapped). */
private val DETAIL_TAGS = listOf(
    "opening_hours", "website", "contact:website", "phone", "contact:phone", "cuisine", "wheelchair",
    "outdoor_seating", "diet:vegetarian", "diet:vegan",
)

/**
 * How notable a place is, from 0 (a name and a kind) to about 2.3. A Wikidata item counts most; a
 * chain's branch often carries the brand's item, so there it counts only with an article.
 */
fun notability(tags: Map<String, String>): Double {
    var score = 0.0
    val article = !tags["wikipedia"].isNullOrEmpty()
    if (!tags["wikidata"].isNullOrEmpty() && (article || tags["brand"].isNullOrEmpty())) score += 1.0
    if (article) score += 0.5
    if (!tags["image"].isNullOrEmpty() || !tags["wikimedia_commons"].isNullOrEmpty()) score += 0.25
    val stars = Regex("""^\d+(\.\d+)?""").find(tags["stars"].orEmpty())?.value?.toDoubleOrNull()
    if (stars != null && stars > 0) score += min(stars, 5.0) * 0.1
    val details = DETAIL_TAGS.filter { !tags[it].isNullOrEmpty() }.map { it.removePrefix("contact:") }.toSet()
    score += min(details.size, 6) * 0.05
    return score
}

/** Notability against distance: each doubling of (150 m + distance) costs a Wikidata item's worth. */
fun relevance(tags: Map<String, String>, distanceM: Double): Double =
    notability(tags) - log2(1 + max(0.0, distanceM) / 150)

/** Most relevant first; equal ones nearest first. */
fun <T> byRelevance(list: List<T>, tags: (T) -> Map<String, String>, distanceM: (T) -> Double): List<T> =
    list.map { Triple(it, relevance(tags(it), distanceM(it)), distanceM(it)) }
        .sortedWith(compareByDescending<Triple<T, Double, Double>> { it.second }.thenBy { it.third })
        .map { it.first }

enum class FilterGroup { KIND, BRAND, ATTR, CUISINE }

/** The attribute filters, in the order of their chips (web: `ATTRS`). A place without the tag doesn't say. */
enum class NearbyAttr(val tag: String, val test: (Map<String, String>) -> Boolean) {
    VEGETARIAN("diet:vegetarian", { yes(it["diet:vegetarian"]) || yes(it["diet:vegan"]) }),
    VEGAN("diet:vegan", { yes(it["diet:vegan"]) }),
    GLUTEN_FREE("diet:gluten_free", { yes(it["diet:gluten_free"]) }),

    // "limited" (some dishes) is not halal or kosher
    HALAL("diet:halal", { yes(it["diet:halal"]) }),
    KOSHER("diet:kosher", { yes(it["diet:kosher"]) }),

    // "sidewalk", "garden", "terrace" … say where, all mean yes
    OUTDOOR("outdoor_seating", { !it["outdoor_seating"].isNullOrEmpty() && it["outdoor_seating"] != "no" }),
    WHEELCHAIR("wheelchair", { it["wheelchair"] == "yes" || it["wheelchair"] == "designated" }),
    TAKEAWAY("takeaway", { yes(it["takeaway"]) }),
    FREE("fee", { it["fee"] == "no" }),
}

private fun yes(v: String?) = v == "yes" || v == "only" || v == "designated"

/** One chip: `value` is the OSM kind ("museum"), brand ("Aral", as spelled in the list), cuisine ("pizza") or a [NearbyAttr] name. */
data class NearbyFilter(val group: FilterGroup, val value: String)

/** `more`: a brand behind "More brands". */
data class FilterOption(val filter: NearbyFilter, val count: Int, val more: Boolean = false)

private fun cuisines(tags: Map<String, String>): List<String> =
    tags["cuisine"].orEmpty().split(";").map { it.trim().lowercase() }.filter { it.isNotEmpty() }

private fun kindOf(category: String?): String = category?.split("=")?.getOrNull(1).orEmpty()

/** All kinds of a place, once each (nearbyRank.ts `kindsOf`). */
private fun kindsOf(p: Place): List<String> = (listOf(p.category) + p.otherCategories).map { kindOf(it) }.filter { it.isNotEmpty() }.distinct()

/**
 * Whose place it is: its brand. A charging station's operator first: 85 % of them name it in OSM
 * and the live feeds name nothing else, half as many have a brand (nearbyRank.ts `brandsOf`).
 */
private fun brandsOf(p: Place): List<String> {
    val operator = p.tags["operator"]?.takeIf { it.isNotEmpty() && p.category == "amenity=charging_station" }
    return (operator ?: p.tags["brand"].orEmpty()).split(";").filter { brandKeys(it).isNotEmpty() }
}

private val MARKS = Regex("""[\p{M}'’`]""")
private val NO_WORD = Regex("""[^\p{L}\p{N}]+""")

/** A list asks for the same few names thousands of times. */
private val keysOfBrand = ConcurrentHashMap<String, List<String>>()

/**
 * The names a brand goes by, the whole one last: "EnBW Energie AG" → enbw, enbwenergie,
 * enbwenergieag. So "ARAL" is "Aral", and "Esso Express", "Aral AG" and "BP FERMIN" (feeds add the
 * company or the station) are found under the shorter name.
 */
private fun brandKeys(name: String): List<String> = keysOfBrand.getOrPut(name) {
    val words = Normalizer.normalize(name, Normalizer.Form.NFKD).replace(MARKS, "").lowercase().split(NO_WORD).filter { it.isNotEmpty() }
    val keys = words.indices.map { words.subList(0, it + 1).joinToString("") }
    keys.filterIndexed { i, key -> key.length > 1 || i == keys.lastIndex }
}

private fun brandKey(name: String): String = brandKeys(name).lastOrNull().orEmpty()

private fun attrOf(f: NearbyFilter): NearbyAttr? = NearbyAttr.entries.firstOrNull { it.name == f.value }

private fun has(p: Place, f: NearbyFilter): Boolean = when (f.group) {
    FilterGroup.KIND -> f.value in kindsOf(p)
    FilterGroup.BRAND -> brandKey(f.value).let { key -> brandsOf(p).any { key in brandKeys(it) } }
    FilterGroup.CUISINE -> f.value in cuisines(p.tags)
    FilterGroup.ATTR -> attrOf(f)?.test?.invoke(p.tags) == true
}

/** Has it, or nobody mapped whether it does. */
private fun mayHave(p: Place, f: NearbyFilter): Boolean = has(p, f) || when (f.group) {
    FilterGroup.KIND -> false
    FilterGroup.BRAND -> brandsOf(p).isEmpty()
    FilterGroup.CUISINE -> p.tags["cuisine"].isNullOrEmpty()
    FilterGroup.ATTR -> attrOf(f)?.let { p.tags[it.tag].isNullOrEmpty() } == true
}

/** What has to hold, each by one of its chips: pizza or burger, vegan, outdoor seating. */
fun filterParts(active: Set<NearbyFilter>): List<Set<NearbyFilter>> =
    active.groupBy { if (it.group == FilterGroup.ATTR) it else it.group }.values.map { it.toSet() }

/** Any of a group's chips (pizza or burger), and every group (vegan and outdoor seating). */
fun matchesFilters(p: Place, active: Set<NearbyFilter>): Boolean = matches(p, active, ::has)

private fun matches(p: Place, active: Set<NearbyFilter>, test: (Place, NearbyFilter) -> Boolean): Boolean =
    active.isEmpty() || filterParts(active).all { part -> part.any { test(p, it) } }

/** The filters hide places that may well pass: nobody mapped whether they are halal. */
fun hidesUnknown(places: List<Place>, active: Set<NearbyFilter>): Boolean =
    active.isNotEmpty() && places.any { !matchesFilters(it, active) && matches(it, active, ::mayHave) }

/**
 * What to ask the search for (`osm_extra`) to find more places further away that pass the filters
 * few places do: one restaurant in a hundred says that it is halal, a brand has one or two of the
 * nearest stations. A brand in the spellings of `places`; empty: nothing to ask.
 */
fun furtherExtra(active: Set<NearbyFilter>, places: List<Place>): List<String> = filterParts(active).mapNotNull { part ->
    val filter = part.first()
    val attr = if (filter.group == FilterGroup.ATTR) attrOf(filter) else null
    if (attr == NearbyAttr.HALAL || attr == NearbyAttr.KOSHER) return@mapNotNull "${attr.tag}:yes,only"
    if (filter.group != FilterGroup.BRAND) return@mapNotNull null
    val wanted = part.map { brandKey(it.value) }
    val values = (part.map { it.value } + places.flatMap { brandsOf(it) })
        .filter { name -> brandKeys(name).any { it in wanted } }
        .map { it.trim().lowercase() }
        // the parameter's own signs
        .filter { name -> name.none { it in ",|:" } }
        .distinct().take(16).joinToString(",")
    val charging = places.any { it.category == "amenity=charging_station" }
    if (values.isEmpty()) null else "brand:$values" + if (charging) "|operator:$values" else ""
}

/**
 * The places found further away that the list doesn't have yet. A live feed's station (its id is
 * "source:…", as an Overture place's) is the same as one of that kind and brand up to 150 m away.
 */
fun notListed(found: List<Place>, listed: List<Place>, active: Set<NearbyFilter>): List<Place> {
    val ids = listed.map { it.id }.toSet()
    val brands = active.filter { it.group == FilterGroup.BRAND }.toSet()
    val feed = listed.filter { ":" in it.id && !it.id.startsWith("overture:") && matchesFilters(it, brands) }
    return found.filter { p -> p.id !in ids && feed.none { it.category == p.category && distanceM(it.lngLat, p.lngLat) < 150 } }
}

/** Of the filters that left nothing: those no place passes, else all (none passes every one). */
fun <F> emptiedBy(places: List<Place>, filters: List<F>, test: (F, Place) -> Boolean): List<F> =
    filters.filter { f -> places.none { test(f, it) } }.ifEmpty { filters }

private const val MAX_CUISINES = 6
private const val MAX_KINDS = 5

/** Brands with a chip at once; the rest are behind "More brands" (a city has 10 to 40). */
private const val MAX_BRANDS = 3

/**
 * The brands of the places, the most frequent first, spelled as most of them do. A longer name
 * joins the shorter one it begins with when the list has that too. None when each has one place:
 * the list says as much. Chips that are on stay as they are (nearbyRank.ts `brandOptions`).
 */
private fun brandOptions(places: List<Place>, active: List<String>): List<FilterOption> {
    val spelled = LinkedHashMap<String, LinkedHashMap<String, Int>>()
    for (value in active) spelled[brandKey(value)] = linkedMapOf(value to Int.MAX_VALUE)
    for (name in places.flatMap { brandsOf(it) }) {
        val names = spelled.getOrPut(brandKey(name)) { LinkedHashMap() }
        val trimmed = name.trim()
        if (names[trimmed] != Int.MAX_VALUE) names[trimmed] = (names[trimmed] ?: 0) + 1
    }
    val options = spelled.entries
        .filter { (key, names) -> names.keys.any { it in active } || brandKeys(names.keys.first()).none { it != key && it in spelled } }
        .map { (_, names) ->
            val f = NearbyFilter(FilterGroup.BRAND, names.entries.sortedByDescending { it.value }.first().key)
            FilterOption(f, places.count { has(it, f) })
        }
        .sortedWith(compareByDescending<FilterOption> { it.count }.thenBy(String.CASE_INSENSITIVE_ORDER) { it.filter.value })
    fun isOn(o: FilterOption) = o.filter.value in active
    val several = options.any { it.count > 1 && it.count < places.size }
    val offered = options.filter { isOn(it) || (several && it.count < places.size) }
    val first = offered.filterIndexed { i, o -> isOn(o) || (i < MAX_BRANDS && o.count > 1) }
    return if (offered.size - first.size < 2) offered else offered.map { if (it in first) it else it.copy(more = true) }
}

/**
 * Chips for the list: kinds (when there are several), `brands` where wanted (not among restaurants:
 * their kitchen and terrace tell them apart), attributes, then the most common cuisines.
 * Offered when some places have it but not all, and always while it is on. `labelled` drops values
 * with no name in the user's language.
 */
fun filterOptions(
    places: List<Place>,
    active: Set<NearbyFilter>,
    brands: Boolean = false,
    labelled: (NearbyFilter) -> Boolean = { true },
): List<FilterOption> {
    // each chip counted among the places it would choose from: those of the other chips that are
    // on (and of the other attributes: they add up), so no chip leads to an empty list
    fun baseOf(group: FilterGroup): List<Place> {
        val others = if (group == FilterGroup.ATTR) active else active.filterTo(HashSet()) { it.group != group }
        return places.filter { matchesFilters(it, others) }
    }
    fun offer(f: NearbyFilter, n: Int, total: Int, min: Int) = f in active || (n >= min && n < total && labelled(f))
    val out = ArrayList<FilterOption>()
    val kindBase = baseOf(FilterGroup.KIND)
    val kinds = kindBase.flatMap { kindsOf(it) }.groupingBy { it }.eachCount()
    val shownKinds = if (kinds.size > 1) {
        kinds.entries.sortedWith(compareByDescending<Map.Entry<String, Int>> { it.value }.thenBy { it.key })
            .map { FilterOption(NearbyFilter(FilterGroup.KIND, it.key), it.value) }
            .filter { offer(it.filter, it.count, kindBase.size, 2) }
            .take(MAX_KINDS)
            .toMutableList()
    } else {
        mutableListOf()
    }
    // an active kind stays too (else "Search this area" in a park-only area keeps filtering for
    // museums, with no chip left to switch that off)
    for (f in active) if (f.group == FilterGroup.KIND && shownKinds.none { it.filter == f }) shownKinds += FilterOption(f, kinds[f.value] ?: 0)
    out += shownKinds
    val activeBrands = active.filter { it.group == FilterGroup.BRAND }.map { it.value }
    if (brands || activeBrands.isNotEmpty()) out += brandOptions(baseOf(FilterGroup.BRAND), activeBrands)
    val attrBase = baseOf(FilterGroup.ATTR)
    for (a in NearbyAttr.entries) {
        val f = NearbyFilter(FilterGroup.ATTR, a.name)
        val n = attrBase.count { a.test(it.tags) }
        if (offer(f, n, attrBase.size, 1)) out += FilterOption(f, n)
    }
    val cuisineBase = baseOf(FilterGroup.CUISINE)
    val byCuisine = cuisineBase.flatMap { cuisines(it.tags).toSet() }.groupingBy { it }.eachCount()
    val shown = byCuisine.entries.sortedWith(compareByDescending<Map.Entry<String, Int>> { it.value }.thenBy { it.key })
        .map { FilterOption(NearbyFilter(FilterGroup.CUISINE, it.key), it.value) }
        .filter { offer(it.filter, it.count, cuisineBase.size, 2) }
        .take(MAX_CUISINES)
        .toMutableList()
    // an active cuisine stays even when it isn't among the most common any more
    for (f in active) if (f.group == FilterGroup.CUISINE && shown.none { it.filter == f }) shown += FilterOption(f, byCuisine[f.value] ?: 0)
    out += shown
    return out
}

/**
 * The tags a row's media request names (nearbyRank.ts `mediaQuery`): wikidata, wikipedia, image,
 * commons. A branch's wikidata without an article is often the brand's item (as in `notability`):
 * left out, else the chain's photo and "fast food restaurant chain" would describe another place.
 */
fun mediaQuery(tags: Map<String, String>): List<Pair<String, String>> = buildList {
    val article = tags["wikipedia"]?.takeIf { it.isNotEmpty() }
    tags["wikidata"]?.takeIf { it.isNotEmpty() && (article != null || tags["brand"].isNullOrEmpty()) }?.let { add("wikidata" to it) }
    article?.let { add("wikipedia" to it) }
    tags["image"]?.takeIf { it.isNotEmpty() }?.let { add("image" to it) }
    tags["wikimedia_commons"]?.takeIf { it.isNotEmpty() }?.let { add("commons" to it) }
}

/** Whether the places service may have a picture or a line for this place (nearbyRank.ts `hasMediaTags`). */
fun hasMediaTags(tags: Map<String, String>): Boolean = mediaQuery(tags).isNotEmpty()

/** Rows that get a picture: the first few of the list (a list of 50 is no 50 requests; web: `MAX_ROW_MEDIA`). */
const val MAX_ROW_MEDIA = 8

/** The places of a list that get a picture and a line: the first ones that link to something. */
fun <T> rowMediaWanted(places: List<T>, tags: (T) -> Map<String, String>): List<T> =
    places.asSequence().filter { hasMediaTags(tags(it)) }.take(MAX_ROW_MEDIA).toList()

/** How far the map's middle moves from where a list searched before "Search this area" is offered (web: `RADIUS_KM * 400`). */
const val AREA_MOVED_M = 400.0

/** Below this zoom a list opened from the map has no area to search (web: `AREA_MIN_ZOOM`). */
const val AREA_MIN_ZOOM = 11.0

/**
 * Whether a list offers "Search this area" after the user moved the map (web: CategoryPanel.tsx,
 * on the move's end): the map's middle a few streets from where it searched; with no search yet,
 * once the map is close enough to have an area.
 */
fun movedAway(searched: LngLat?, now: LngLat, zoom: Double): Boolean =
    if (searched == null) zoom >= AREA_MIN_ZOOM else distanceM(searched, now) > AREA_MOVED_M

/**
 * The list's lookup, wider and wider (`stepsKm`) until `enough` of its places count, or the widest
 * step's answer, with its radius. `counted` is what the list will show of an answer: with "open
 * now" on, only the open places, so a first step full of closed supermarkets on a Sunday doesn't
 * end the search before the open one at the station (web: `widenUntil`).
 */
inline fun <T> widenUntil(
    stepsKm: List<Double>,
    lookup: (Double, List<Double>) -> Pair<T, Double?>,
    counted: (T) -> Int,
    enough: Int,
): Pair<T, Double> {
    require(stepsKm.isNotEmpty()) { "widenUntil: no radius" }
    var last: Pair<T, Double>? = null
    var canWiden = true
    for ((i, km) in stepsKm.withIndex()) {
        if (last != null && km <= last.second) continue
        val (answer, used) = lookup(km, if (canWiden) stepsKm.drop(i + 1) else emptyList())
        // No radius reported: keep the rest of this list on the original API.
        canWiden = used != null
        last = answer to (used ?: km)
        if (counted(answer) >= enough) break
    }
    return last!!
}
