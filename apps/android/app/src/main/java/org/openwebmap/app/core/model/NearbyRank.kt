package org.openwebmap.app.core.model

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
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

private val STAR_VALUE = Regex("""^\d+(\.\d+)?""")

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
    val stars = STAR_VALUE.find(tags["stars"].orEmpty())?.value?.toDoubleOrNull()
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
    list.map {
        val distance = distanceM(it)
        Triple(it, relevance(tags(it), distance), distance)
    }
        .sortedWith(compareByDescending<Triple<T, Double, Double>> { it.second }.thenBy { it.third })
        .map { it.first }

enum class FilterGroup { KIND, ATTR, CUISINE }

/** The attribute filters, in the order of their chips (web: `ATTRS`). */
enum class NearbyAttr(val test: (Map<String, String>) -> Boolean) {
    VEGETARIAN({ yes(it["diet:vegetarian"]) || yes(it["diet:vegan"]) }),
    VEGAN({ yes(it["diet:vegan"]) }),
    GLUTEN_FREE({ yes(it["diet:gluten_free"]) }),

    // "sidewalk", "garden", "terrace" … say where, all mean yes
    OUTDOOR({ !it["outdoor_seating"].isNullOrEmpty() && it["outdoor_seating"] != "no" }),
    WHEELCHAIR({ it["wheelchair"] == "yes" || it["wheelchair"] == "designated" }),
    TAKEAWAY({ yes(it["takeaway"]) }),
    FREE({ it["fee"] == "no" }),
}

private fun yes(v: String?) = v == "yes" || v == "only" || v == "designated"

/** One chip: `value` is the OSM kind ("museum"), cuisine ("pizza") or a [NearbyAttr] name. */
data class NearbyFilter(val group: FilterGroup, val value: String)

data class FilterOption(val filter: NearbyFilter, val count: Int)

private fun cuisines(tags: Map<String, String>): List<String> =
    tags["cuisine"].orEmpty().split(";").map { it.trim().lowercase() }.filter { it.isNotEmpty() }

private fun kindOf(category: String?): String = category?.split("=")?.getOrNull(1).orEmpty()

/** All kinds of a place, once each (nearbyRank.ts `kindsOf`). */
private fun kindsOf(p: Place): List<String> = (listOf(p.category) + p.otherCategories).map { kindOf(it) }.filter { it.isNotEmpty() }.distinct()

private fun has(p: Place, f: NearbyFilter): Boolean = when (f.group) {
    FilterGroup.KIND -> f.value in kindsOf(p)
    FilterGroup.CUISINE -> f.value in cuisines(p.tags)
    FilterGroup.ATTR -> NearbyAttr.entries.firstOrNull { it.name == f.value }?.test?.invoke(p.tags) == true
}

/** Any of a group's chips (pizza or burger), and every group (vegan and outdoor seating). */
fun matchesFilters(active: Set<NearbyFilter>): (Place) -> Boolean {
    val groups = active.groupBy { it.group }
    return { p ->
        groups.all { (group, filters) ->
            if (group == FilterGroup.ATTR) filters.all { has(p, it) } else filters.any { has(p, it) }
        }
    }
}

private const val MAX_CUISINES = 6
private const val MAX_KINDS = 5

/**
 * Chips for the list: kinds (when there are several), attributes, then the most common cuisines.
 * Offered when some places have it but not all, and always while it is on. `labelled` drops values
 * with no name in the user's language.
 */
fun filterOptions(
    places: List<Place>,
    active: Set<NearbyFilter>,
    labelled: (NearbyFilter) -> Boolean = { true },
): List<FilterOption> {
    // each chip counted among the places it would choose from: those of the other chips that are
    // on (and of the other attributes: they add up), so no chip leads to an empty list
    fun baseOf(group: FilterGroup): List<Place> {
        val others = if (group == FilterGroup.ATTR) active else active.filterTo(HashSet()) { it.group != group }
        return places.filter(matchesFilters(others))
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
