package org.openwebmap.app.core.text

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.MAX_LIST_NAME
import org.openwebmap.app.core.model.MAX_NOTE
import org.openwebmap.app.core.model.MAX_SAVED
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.model.listNamed
import org.openwebmap.app.core.model.listNames
import org.openwebmap.app.core.model.lists
import org.openwebmap.app.core.model.withLists
import org.openwebmap.app.core.place.OVERTURE_ID
import org.openwebmap.app.core.place.overtureId
import org.openwebmap.app.core.place.overtureRef
import org.openwebmap.app.core.place.overtureTagsFromRef
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToLong

/*
 * Sharing one list of saved places by link, read-only, without a server: a port of the web
 * app's place/sharedList.ts. The list travels compressed in the link's #fragment (`#list=…`),
 * which browsers never send anywhere; a link made here opens in a browser and the other way
 * round. Whoever has the link sees the list on the map and can save a copy. See
 * docs/research/2026-12-shared-lists.md.
 *
 * The format is compact and versioned: `{"v":1,"n":"<list name>","p":[[name, lon, lat, osm,
 * category, address, note, overture, approximate], …]}` with coordinates to 5 decimals (about 1 m) and empty
 * strings for what a place doesn't have (trailing ones left out). `overture` is a place from
 * Overture Maps: "<source>/<id>" (overtureRef; older readers leave it out).
 */

const val LIST_PARAM = "list"

/** A list of places someone shared. */
data class SharedList(val name: String, val places: List<SavedPlace>)

/**
 * The most a link's list holds: a longer one would be cut by whoever opens it (also by the apps
 * already released), so none is made of it.
 */
const val MAX_SHARED_PLACES = 200

/** Above this a link gets cut by some apps: Telegram splits messages at 4096 characters. */
const val LONG_LINK = 4000

private val OSM_LETTERS = mapOf("node" to "n", "way" to "w", "relation" to "r")
private val OSM_TYPES = mapOf("n" to "node", "w" to "way", "r" to "relation")
private val OSM_REF = Regex("^([nwr])([1-9]\\d{0,14})$")

private fun round(v: Double) = (v * 1e5).roundToLong() / 1e5

private fun fixed(d: Double, digits: Int) = "%.${digits}f".format(Locale.ROOT, d)

private fun coordKey(p: Place) = "${round(p.lngLat.lon)},${round(p.lngLat.lat)}"

/**
 * What makes two places the same one, whatever their ids: saved places have ids of different
 * forms (search: "W123", links: "w123"), a place from Overture Maps has its id (two practices
 * of one house share coordinates), and a pin's coordinates are shared to 5 decimals.
 */
fun placeKey(p: Place): String = when {
    p.osmType != null && p.osmId != null -> "${p.osmType}${p.osmId}"
    else -> overtureId(p)?.let { "overture:$it" } ?: coordKey(p)
}

/**
 * The places of a list as they are shared: never home or work (that's where someone lives),
 * also not a copy of them saved under another id (`saved`: all the user's saved places),
 * notes only when the user says so (they are written as private), nothing else of what the
 * user added: not their own label for a place ("Mum"), nor its other lists.
 */
fun shareablePlaces(places: List<SavedPlace>, withNotes: Boolean, saved: List<SavedPlace> = places): List<SavedPlace> {
    // (by coordinates too: a copy of home saved as a place there)
    val homes = saved.filter { it.label != null }.flatMap { listOf(placeKey(it.place), coordKey(it.place)) }.toSet()
    return places.filter { it.label == null && placeKey(it.place) !in homes && coordKey(it.place) !in homes }.map { SavedPlace(it.place, note = it.note.takeIf { withNotes }) }
}

fun encodeList(list: SharedList): String = buildJsonObject {
    put("v", 1)
    put("n", list.name)
    put(
        "p",
        buildJsonArray {
            for (s in list.places) {
                val p = s.place
                val osm = OSM_LETTERS[p.osmType]?.let { letter -> p.osmId?.let { "$letter$it" } }.orEmpty()
                val strings = mutableListOf(osm, p.category.orEmpty(), p.address.orEmpty(), s.note.orEmpty(), overtureRef(p).orEmpty())
                if (p.approximate) strings.add("1")
                while (strings.isNotEmpty() && strings.last().isEmpty()) strings.removeAt(strings.size - 1)
                add(
                    buildJsonArray {
                        add(JsonPrimitive(p.name))
                        add(JsonPrimitive(round(p.lngLat.lon)))
                        add(JsonPrimitive(round(p.lngLat.lat)))
                        strings.forEach { add(JsonPrimitive(it)) }
                    },
                )
            }
        },
    )
}.toString()

private fun text(v: Any?, max: Int): String =
    ((v as? JsonPrimitive)?.takeIf { it.isString }?.content ?: "").replace(Regex("\\s+"), " ").trim().take(max)

/** A shared list from its JSON; null for anything else (it's user input). */
fun decodeList(json: String): SharedList? {
    val data = runCatching { Json.parseToJsonElement(json) }.getOrNull() as? JsonObject ?: return null
    val v = data["v"] as? JsonPrimitive
    if (v == null || v.isString || v.intOrNull != 1) return null
    val rows = data["p"] as? JsonArray ?: return null
    val name = text(data["n"], MAX_LIST_NAME)
    val places = mutableListOf<SavedPlace>()
    val keys = mutableSetOf<String>()
    for (row in rows.take(MAX_SHARED_PLACES)) {
        if (row !is JsonArray) continue
        val rawLon = (row.getOrNull(1) as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull ?: continue
        val rawLat = (row.getOrNull(2) as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull ?: continue
        if (!rawLon.isFinite() || !rawLat.isFinite() || abs(rawLon) > 180 || abs(rawLat) > 90) continue
        // as the link's own: so a pin's id and its place key agree (a hand-made link may say more)
        val lon = round(rawLon)
        val lat = round(rawLat)
        val osm = (row.getOrNull(3) as? JsonPrimitive)?.takeIf { it.isString }?.content?.let(OSM_REF::matchEntire)
        // (the ids search gives: places saved from a shared list are like the others)
        val tags = if (osm != null) null else overtureTagsFromRef((row.getOrNull(7) as? JsonPrimitive)?.takeIf { it.isString }?.content)
        val id = osm?.value?.uppercase(Locale.ROOT)
            ?: tags?.get(OVERTURE_ID)?.let { "overture:$it" }
            ?: "pin:${fixed(lon, 6)},${fixed(lat, 6)}"
        val placeName = text(row.getOrNull(0), 200).ifEmpty { "${fixed(lat, 5)}, ${fixed(lon, 5)}" }
        val category = text(row.getOrNull(4), 100).takeIf { '=' in it }
        val address = text(row.getOrNull(5), 300).ifEmpty { null }
        val place = Place(
            id = id,
            name = placeName,
            lngLat = LngLat(lon, lat),
            address = address,
            approximate = text(row.getOrNull(8), 2) == "1",
            category = category,
            osmType = osm?.let { OSM_TYPES[it.groupValues[1]] },
            osmId = osm?.groupValues?.get(2)?.toLongOrNull(),
            tags = tags.orEmpty(),
        )
        // the same place twice: once (as "already saved" sees it, placeKey)
        if (!keys.add(placeKey(place))) continue
        // a note keeps its line breaks
        val note = (row.getOrNull(6) as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()?.take(MAX_NOTE)?.ifEmpty { null }
        places += SavedPlace(place, note = note)
    }
    return if (places.isEmpty()) null else SharedList(name, places)
}

/** The link of a list: `origin/#list=…`. */
fun sharedListLink(list: SharedList, origin: String): String = "${origin.trimEnd('/')}/#$LIST_PARAM=${packText(encodeList(list))}"

/** The list in a `#list=` value; null for a broken or cut-off link. */
fun readSharedList(value: String): SharedList? = unpackText(value)?.let(::decodeList)

private val LIST_IN_LINK = Regex("\\bhttps?://[^\\s#]*#(?:[^\\s]*&)?$LIST_PARAM=([A-Za-z0-9_-]+)", RegexOption.IGNORE_CASE)

/**
 * The shared list's value in a link or a shared text (`…/#list=…`). Any server's link: the
 * list travels in the link itself, nothing is asked of that server.
 */
fun sharedListIn(text: String): String? = LIST_IN_LINK.find(text)?.groupValues?.get(1)

/**
 * What "Save a copy" did: the saved places after it, how many were new, how many didn't fit, and
 * the list they are on.
 */
data class SavedCopy(val saved: List<SavedPlace>, val added: Int, val skipped: Int, val name: String)

/**
 * A shared list saved as a copy: its places go into the user's list of its name (`fallbackName`
 * for a list without one), with the sharer's notes, first (the newest). Places already saved
 * stay as they are, and are on that list too. Only as many new ones as fit into the saved places
 * (MAX_SAVED). `saved` itself when there is nothing to do.
 */
fun withSavedCopy(saved: List<SavedPlace>, list: SharedList, fallbackName: String): SavedCopy {
    val name = listNamed(listNames(saved), list.name.ifEmpty { fallbackName }) ?: fallbackName
    val own = saved.mapTo(HashSet()) { placeKey(it.place) }
    val shared = list.places.mapTo(HashSet()) { placeKey(it.place) }
    val fresh = list.places.filter { placeKey(it.place) !in own }
    val room = (MAX_SAVED - saved.size).coerceAtLeast(0)
    val added = fresh.take(room).map { it.copy(list = name) }
    var changed = added.isNotEmpty()
    val kept = saved.map { p ->
        // (never home or work: they aren't in the list, a hand-made link may say otherwise)
        if (p.label != null || placeKey(p.place) !in shared || name in p.lists) return@map p
        changed = true
        p.withLists(p.lists + name)
    }
    return SavedCopy(if (changed) added + kept else saved, added.size, fresh.size - added.size, name)
}
