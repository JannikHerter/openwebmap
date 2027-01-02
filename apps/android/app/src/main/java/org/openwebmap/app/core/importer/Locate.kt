package org.openwebmap.app.core.importer

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.openwebmap.app.core.api.Geocoder
import org.openwebmap.app.core.api.isTransitStop
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.matchRadius
import org.openwebmap.app.core.model.sameName
import java.text.Normalizer
import kotlin.math.max
import kotlin.math.min

/*
 * Finds the places a file has no exact coordinates for, with our own search: by name near the
 * hint a Google link gives, or by address. A wrong place is worse than none, so what isn't surely
 * the one meant is left as it is, for the user to decide. A port of the web app's importer/locate.ts.
 */

/** Whether our search could find the item's place: it has none yet, and there is a hint or an address. */
fun canLocate(item: ImportItem): Boolean =
    item.found == null && (item.approximate || (item.lngLat == null && item.extra.address != null))

/** A shop or café is this near the hint, a branch of a chain nearer: the next one is another. */
private const val NEAR_M = 1000.0
private const val BRANCH_M = 300.0

/** Things of one name this near each other are at one spot (a tower, its ticket office). */
private const val ONE_SPOT_M = 600.0
private const val ONE_PLACE_M = 100.0

private val MARKS = Regex("\\p{M}")
private val WORD = Regex("[\\p{L}\\p{N}]+")

private fun words(text: String?): List<String> =
    WORD.findAll(Normalizer.normalize(text.orEmpty(), Normalizer.Form.NFKD).replace(MARKS, "").lowercase()).map { it.value }.toList()

/**
 * The same name but for the order of its words and the town: "Volksgarten Köln" is the
 * Volksgarten in Köln.
 */
private fun called(name: String, p: Place): Boolean {
    val wanted = words(name)
    val about = listOf(p.address, p.city, p.addr?.city).flatMapTo(HashSet(), ::words)
    return listOfNotNull(p.name, p.localName, p.tags["name"]).any { n ->
        if (sameName(n, name)) return@any true
        val own = words(n)
        own.isNotEmpty() && own.all { it in wanted } && wanted.all { it in own || it in about }
    }
}

private val PART_OF_TOWN =
    setOf("place=borough", "place=suburb", "place=quarter", "place=neighbourhood", "place=city_block", "boundary=statistical")

/** Zero inside a place's own area: a town is where its name is, and everywhere around it. */
private fun awayFrom(at: LngLat, p: Place): Double {
    val inside = p.bbox?.let { (w, s, e, n) -> at.lon in w..e && at.lat in s..n } == true
    return if (inside) 0.0 else distanceM(p.lngLat, at)
}

/**
 * The place of that name near a hint, of what the search found there (the most important first);
 * null if several could be meant. `errorM`: how far off the hint can be.
 */
internal fun placeNamed(name: String, hint: LngLat, found: List<Place>, errorM: Double = CELL_ERROR_M): Place? {
    // only what an encyclopedia knows can be far away: the next branch of a bakery is another one
    fun within(p: Place) = min(errorM, if ("wikidata" in p.tags) errorM else if ("brand" in p.tags) BRANCH_M else NEAR_M)
    val named = found.filter { called(name, it) && awayFrom(hint, it) <= errorM }
    val near = named.filter { awayFrom(hint, it) <= within(it) }
    // the quarter or the sight it is called after, which the search may know by another name
    if (near.any { it.category in PART_OF_TOWN }) return null
    // not a stop or a street named after the place
    fun isSight(p: Place) = !isTransitStop(p) && p.category?.startsWith("highway=") != true
    val sights = near.filter(::isSight)
    val places = sights.ifEmpty { near }
    val best = places.firstOrNull() ?: return null
    // A short title may mean a higher-ranked landmark with a longer name. Don't silently
    // substitute a namesake (e.g. the taxi stand outside a museum).
    val wanted = words(name)
    for (p in found) {
        if (p === best) break
        if ("wikidata" !in p.tags || !isSight(p) || awayFrom(hint, p) > errorM) continue
        val longer = listOfNotNull(p.name, p.localName, p.tags["name"]).any { n ->
            val own = words(n)
            own.size > wanted.size && own.containsAll(wanted)
        }
        if (wanted.isNotEmpty() && longer) return null
    }
    fun elsewhere(a: Place, b: Place) = distanceM(a.lngLat, b.lngLat) > if (a.category == b.category) ONE_PLACE_M else ONE_SPOT_M
    // the hint can be so far off that any branch in reach may be meant; a famous one stands out
    fun rivals(p: Place) = when {
        "wikidata" in p.tags -> places
        sights.isNotEmpty() -> named.filter(::isSight)
        else -> named
    }.filter { elsewhere(it, p) }
    if (rivals(best).isEmpty()) return best
    // several: the one at the hint, if the others are clearly further away
    val nearest = places.minBy { awayFrom(hint, it) }
    val away = awayFrom(hint, nearest)
    if (away > BRANCH_M) return null
    val clear = max(ONE_PLACE_M, 3 * away)
    return nearest.takeIf { rivals(nearest).all { awayFrom(hint, it) > clear } }
}

/**
 * Whether a place was imported from another app's file, which has no more than a name and a
 * position, and is still to be matched with the search index (`indexed`).
 */
fun isBareImport(place: Place): Boolean = place.id.startsWith("pin:") && !place.isPin && place.osmId == null

/**
 * The place of the index that an imported one with exact coordinates is: of its name, and as near
 * as a label on the map has to be. Asked when its card opens, not at the import: that sends
 * nothing about places whose position the file has.
 */
suspend fun Geocoder.indexed(place: Place): Place? {
    val here = placesNamed(place.name, place.lngLat).filter { distanceM(it.lngLat, place.lngLat) < matchRadius(it) }
    return placeNamed(place.name, place.lngLat, here)
}

private val LONG_NUMBER = Regex("^\\d{4,}$")

/**
 * The house an address names: the street, the number and the postcode are all in it, or the town
 * if the address has no postcode. Null if there are several (towns of one name).
 */
internal fun houseAt(address: String, found: List<Place>): Place? {
    val wanted = words(address).toSet()
    fun has(text: String?) = words(text).let { all -> all.isNotEmpty() && all.all { it in wanted } }
    val houses = found.filter { p ->
        val addr = p.addr ?: return@filter false
        if (!has(addr.housenumber) || !has(addr.street)) return@filter false
        if (has(addr.postcode)) return@filter true
        // (not the year in "Avenue du 8 Mai 1945")
        val coded = (wanted - words("${addr.street} ${addr.housenumber}").toSet()).any(LONG_NUMBER::matches)
        has(addr.city) && !(addr.postcode != null && coded)
    }
    return houses.firstOrNull()?.takeIf { first -> houses.all { distanceM(it.lngLat, first.lngLat) < ONE_PLACE_M } }
}

private suspend fun Geocoder.locateOne(item: ImportItem): ImportItem {
    val hint = item.lngLat
    if (hint != null) placeNamed(item.name, hint, placesNamed(item.name, hint))?.let { return item.copy(approximate = false, found = it) }
    val address = item.extra.address ?: return item
    val house = houseAt(address, searchPlaces(address, limit = 5))?.lngLat ?: return item
    if (hint != null && distanceM(house, hint) > CELL_ERROR_M) return item
    val place = placeNamed(item.name, house, placesNamed(item.name, house), ONE_PLACE_M)
    // not in OpenStreetMap: it is still at its address
    return if (place != null) item.copy(approximate = false, found = place) else item.copy(approximate = false, lngLat = house)
}

/** At a time: hundreds of places must not hold up other people's searches. */
private const val AT_ONCE = 2

/** So many failures in a row: the search can't be reached. */
private const val GIVE_UP = 3

/**
 * Looks up the items that `canLocate`. `onFound` gets each as it is answered, by its index. Throws
 * when the search can't be reached; what was found until then has been handed over. `onFound` is
 * called one at a time, on a thread in the background.
 */
suspend fun Geocoder.locate(items: List<ImportItem>, onFound: (Int, ImportItem) -> Unit): Unit = withContext(Dispatchers.Default.limitedParallelism(1)) {
    // a place on three lists is asked for once
    val open = ArrayDeque(
        items.withIndex().filter { canLocate(it.value) }.groupBy { (_, item) -> Triple(item.name, item.lngLat, item.extra.address) }.values,
    )
    var failures = 0
    repeat(AT_ONCE) {
        launch {
            while (true) {
                val same = open.removeFirstOrNull() ?: break
                val answer = try {
                    locateOne(same.first().value).also { failures = 0 }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if (++failures >= GIVE_UP) throw e
                    null
                }
                for ((i, item) in same) onFound(i, answer?.copy(extra = item.extra, cid = item.cid) ?: item)
            }
        }
    }
}
