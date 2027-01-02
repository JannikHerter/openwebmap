package org.openwebmap.app.core.importer

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.MAX_NOTE
import org.openwebmap.app.core.model.MAX_OWN_LABEL
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.SAVED_MATCH_M
import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.model.cleanName
import org.openwebmap.app.core.model.listsForPlace
import org.openwebmap.app.core.model.sameName
import org.openwebmap.app.core.model.withLists
import org.openwebmap.app.core.place.OVERTURE_ID
import org.openwebmap.app.core.place.overtureTagsFromRef
import java.util.Locale
import kotlin.math.abs
import kotlin.math.floor

/*
 * What every importer reads a file into, a port of the web app's importer/item.ts. Files are
 * untrusted: only the fields below are taken, all of them as text of a limited length. Both apps
 * are tested with the same files (apps/web/src/importer/fixtures).
 */

/** What a file adds to a place. */
data class Extra(
    val address: String? = null,
    val category: String? = null,
    val osmType: String? = null,
    val osmId: Long? = null,
    /** The source and id of a place from Overture Maps. */
    val tags: Map<String, String> = emptyMap(),
    val note: String? = null,
    val lists: List<String> = emptyList(),
    val label: PlaceLabel? = null,
    val ownLabel: String? = null,
    val approximate: Boolean = false,
)

/** A place as a file has it, before it is a saved one. */
data class ImportItem(
    val name: String,
    /** Where it is. None: the file doesn't say, and only the search can find it. */
    val lngLat: LngLat? = null,
    /** `lngLat` is only somewhere near, up to a few kilometres off (Google.kt). */
    val approximate: Boolean = false,
    val extra: Extra = Extra(),
    /** Google's number of the place: two files of one export name the same place by it. */
    val cid: String? = null,
    /** The place of our search index it was found to be (Locate.kt). */
    val found: Place? = null,
)

/** A file's places, whether it has lines or areas too, which can't be saved as places, and whether it is broken. */
data class Contents(val items: List<ImportItem> = emptyList(), val shapes: Boolean = false, val damaged: Boolean = false)

private val OSM_LETTERS = mapOf("node" to "n", "way" to "w", "relation" to "r")
private val OSM_TYPES = mapOf("n" to "node", "w" to "way", "r" to "relation")
private val OSM_REF = Regex("^([nwr])(\\d{1,15})$")

/** "n123" for an OSM object; null for a place that is none. */
fun osmRef(type: String?, id: Long?): String? = if (id == null) null else OSM_LETTERS[type]?.let { "$it$id" }

/** A plain decimal ("50.94", "-1e-3"); not Kotlin's "1d", "0x1p3", "NaN" or "Infinity". */
private val DECIMAL_NUMBER = Regex("^[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?$")

/** (the pattern takes ages for a megabyte of digits) */
internal fun number(text: String?): Double? =
    text?.trim()?.takeIf { it.length <= 40 && DECIMAL_NUMBER.matches(it) }?.toDoubleOrNull()

/** Coordinates that can be a place's. 0, 0 is what apps write when they don't know them. */
internal fun validLngLat(lon: Double?, lat: Double?): LngLat? =
    if (lon == null || lat == null || (lon == 0.0 && lat == 0.0)) null else LngLat(lon, lat).takeIf { it.isValid }

private fun String?.limited(max: Int): String? = this?.trim()?.take(max)?.trim()?.ifEmpty { null }

internal fun noteFrom(vararg parts: String?): String =
    parts.mapNotNull { it?.trim()?.ifEmpty { null } }.distinct().joinToString("\n\n")

private fun fixed(d: Double, digits: Int) = "%.${digits}f".format(Locale.ROOT, d)

/** An item from what a file says; null without a name and a place. */
internal fun makeItem(
    name: String?,
    lngLat: LngLat?,
    address: String? = null,
    note: String? = null,
    lists: List<String?> = emptyList(),
    extra: Extra = Extra(),
): ImportItem? {
    val clean = cleanName(name.orEmpty(), 200)
    if (lngLat == null && clean.isEmpty()) return null
    val on = lists.mapNotNull { it?.let(::cleanName)?.ifEmpty { null } }
    return ImportItem(
        name = clean.ifEmpty { "${fixed(lngLat!!.lat, 5)}, ${fixed(lngLat.lon, 5)}" },
        lngLat = lngLat,
        extra = extra.copy(
            address = address.limited(300) ?: extra.address,
            note = note.limited(MAX_NOTE) ?: extra.note,
            lists = on.ifEmpty { extra.lists },
        ),
    )
}

/**
 * What our own files keep of a saved place besides its name, position, address and note, as
 * `toGeoJSON` and `toGPX` write it. `get`: a field of the file.
 */
internal fun fromOwnProps(moreLists: List<String> = emptyList(), get: (String) -> String?): Extra {
    val osm = OSM_REF.find(get("osm").orEmpty())
    val lists = (listOf(get("list")) + moreLists).mapNotNull { it?.let(::cleanName)?.ifEmpty { null } }
    val label = when (get("label")) {
        "home" -> PlaceLabel.HOME
        "work" -> PlaceLabel.WORK
        else -> null
    }
    return Extra(
        approximate = get("approximate") == "1",
        category = get("category").limited(100),
        osmType = osm?.let { OSM_TYPES.getValue(it.groupValues[1]) },
        osmId = osm?.groupValues?.get(2)?.toLong(),
        tags = if (osm == null) overtureTagsFromRef(get("overture")).orEmpty() else emptyMap(),
        lists = listsForPlace(lists),
        label = label,
        ownLabel = get("ownLabel")?.takeIf { label == null }?.let { cleanName(it, MAX_OWN_LABEL) }?.ifEmpty { null },
    )
}

/** A degree of latitude is over 100 km. A match can be at most one band away. */
private const val BAND_DEG = SAVED_MATCH_M / 100_000
private fun band(at: LngLat) = floor(at.lat / BAND_DEG).toInt()

/** Include neighbours here so each band's candidates stay in saved order. */
private fun byLatitude(saved: List<SavedPlace>): Map<Int, List<Place>> {
    val nearby = HashMap<Int, MutableList<Place>>()
    for ((place) in saved) {
        val row = band(place.lngLat)
        for (key in row - 1..row + 1) nearby.getOrPut(key) { mutableListOf() }.add(place)
    }
    return nearby
}

/**
 * The items that have a place, as saved ones. `saved`: what is saved already. A place of the same
 * name at the same spot there is the one that is meant, under whatever id.
 */
fun toSaved(items: List<ImportItem>, saved: List<SavedPlace> = emptyList()): List<SavedPlace> {
    val names = saved.associateTo(HashMap()) { it.place.id to it.place.name }
    val nearby = lazy(LazyThreadSafetyMode.NONE) { byLatitude(saved) }
    return items.mapNotNull { item ->
        val extra = item.extra
        val at = item.lngLat
        val place = when {
            item.found != null -> item.found
            at == null -> return@mapNotNull null
            else -> placeOf(item, at, names, nearby)
        }
        SavedPlace(place, extra.label, extra.note, ownLabel = extra.ownLabel.takeIf { extra.label == null }).withLists(extra.lists)
    }
}

private fun placeOf(
    item: ImportItem,
    at: LngLat,
    names: HashMap<String, String>,
    nearby: Lazy<Map<Int, List<Place>>>,
): Place {
    val extra = item.extra
    val known = osmRef(extra.osmType, extra.osmId) ?: extra.tags[OVERTURE_ID]?.let { "overture:$it" }
    val pin = "pin:${fixed(at.lon, 6)},${fixed(at.lat, 6)}"
    val place = Place(
        id = known ?: pin,
        name = item.name,
        lngLat = at,
        address = extra.address,
        approximate = item.approximate || extra.approximate,
        category = extra.category,
        osmType = extra.osmType,
        osmId = extra.osmId,
        tags = extra.tags,
    )
    if (known != null) return place
    // (two shops in one building of a spreadsheet are two places)
    val other = names[pin]
    val id = if (other != null && other != item.name) "$pin:${item.name}" else pin
    names[id] = item.name
    val same = if (place.approximate) null else nearby.value[band(at)]?.firstOrNull { isAt(it, item.name, at) }
    return if (same == null) place.copy(id = id) else place.copy(id = same.id, osmType = same.osmType, osmId = same.osmId)
}

private fun isAt(p: Place, name: String, at: LngLat) =
    abs(p.lngLat.lat - at.lat) < BAND_DEG && distanceM(p.lngLat, at) < SAVED_MATCH_M && sameName(p.name, name)
