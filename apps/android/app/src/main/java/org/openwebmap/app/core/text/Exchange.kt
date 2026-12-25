package org.openwebmap.app.core.text

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.importer.osmRef
import org.openwebmap.app.core.model.MAX_SAVED
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.model.listNamed
import org.openwebmap.app.core.model.listNames
import org.openwebmap.app.core.model.lists
import org.openwebmap.app.core.model.withLists
import org.openwebmap.app.core.place.overtureRef
import java.util.Locale

/*
 * Export of saved places, and adding imported ones to them, a port of the web app's
 * lib/exchange.ts. There are no accounts, so files are how people back up their places or move
 * them to another device or app (the web app, Organic Maps, OsmAnd, … read GPX/KML). What reads
 * the files of other apps is in core/importer.
 */

@OptIn(ExperimentalSerializationApi::class)
private val pretty = Json {
    prettyPrint = true
    prettyPrintIndent = "  "
}

private fun labelText(label: PlaceLabel) = label.name.lowercase(Locale.ROOT)

/**
 * What our own files keep of a saved place besides its name, position, address and note, and
 * besides `moreLists` (`fromOwnProps` reads it).
 */
private fun ownProps(s: SavedPlace): List<Pair<String, String>> = listOfNotNull(
    s.place.category?.let { "category" to it },
    osmRef(s.place.osmType, s.place.osmId)?.let { "osm" to it },
    // a place from Overture Maps: "<source>/<id>"
    overtureRef(s.place)?.let { "overture" to it },
    // (several lists: the first in `list`, which is all that older versions read)
    s.list?.let { "list" to it },
    s.label?.let { "label" to labelText(it) },
    s.ownLabel?.let { "ownLabel" to it },
)

fun toGeoJSON(places: List<SavedPlace>): String = pretty.encodeToString(
    JsonObject.serializer(),
    buildJsonObject {
        put("type", "FeatureCollection")
        put(
            "features",
            buildJsonArray {
                for (s in places) {
                    val p = s.place
                    add(
                        buildJsonObject {
                            put("type", "Feature")
                            put(
                                "geometry",
                                buildJsonObject {
                                    put("type", "Point")
                                    put("coordinates", buildJsonArray { add(JsonPrimitive(p.lngLat.lon)); add(JsonPrimitive(p.lngLat.lat)) })
                                },
                            )
                            put(
                                "properties",
                                buildJsonObject {
                                    put("name", p.name)
                                    p.address?.let { put("address", it) }
                                    s.note?.let { put("note", it) }
                                    for ((key, value) in ownProps(s)) put(key, value)
                                    if (s.moreLists.isNotEmpty()) put("moreLists", buildJsonArray { s.moreLists.forEach { add(JsonPrimitive(it)) } })
                                },
                            )
                        },
                    )
                }
            },
        )
    },
)

private fun xmlEscape(text: String) = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

private fun fixed(d: Double, digits: Int) = "%.${digits}f".format(Locale.ROOT, d)

private fun gpxHead(namespaces: String = "") =
    "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<gpx version=\"1.1\" creator=\"OpenWebMap\" xmlns=\"http://www.topografix.com/GPX/1/1\"$namespaces>\n"

/** The first list is the waypoint's group, as other apps read it; the rest only we know. */
fun toGPX(places: List<SavedPlace>): String {
    fun tag(name: String, text: String?) = if (text.isNullOrEmpty()) null else "<$name>${xmlEscape(text)}</$name>"
    val wpts = places.joinToString("\n") { s ->
        val p = s.place
        val own = (ownProps(s).filter { it.first != "list" } + s.moreLists.map { "moreLists" to it }).mapNotNull { (key, value) -> tag("owm:$key", value) }
        val parts = listOfNotNull(
            tag("name", p.name),
            tag("cmt", s.note),
            tag("desc", p.address),
            tag("type", s.list),
            if (own.isEmpty()) null else "<extensions>${own.joinToString("")}</extensions>",
        )
        "  <wpt lat=\"${fixed(p.lngLat.lat, 7)}\" lon=\"${fixed(p.lngLat.lon, 7)}\">\n    ${parts.joinToString("\n    ")}\n  </wpt>"
    }
    return "${gpxHead(" xmlns:owm=\"https://openwebmap.org/gpx/1\"")}$wpts\n</gpx>\n"
}

/** Search uses "N123" where GeoJSON uses "n123": the OSM type and number, not the saved id. */
private fun importKey(p: Place) = if (p.osmType != null && p.osmId != null) "${p.osmType}${p.osmId}" else p.id

/**
 * Adds imported places to the saved ones. One that is saved already stays as it is, and is put on
 * the lists it is imported with too (`updated`): a list is imported whole, whatever was saved
 * before. Home and work stay where they are: an imported label only counts if no saved place has
 * it yet. Only as many as fit into the saved places (MAX_SAVED). `saved` itself when there is
 * nothing to do.
 */
fun mergePlaces(saved: List<SavedPlace>, imported: List<SavedPlace>): MergedPlaces {
    val names = listNames(saved).toMutableList()
    // the lists each place comes with (a file may have it twice), as the user calls them
    val into = HashMap<String, MutableList<String>>()
    val fresh = LinkedHashMap<String, SavedPlace>()
    val ids = saved.mapTo(HashSet()) { importKey(it.place) }
    for (p in imported) {
        val id = importKey(p.place)
        if (id !in ids) fresh[id] = withMissing(fresh[id] ?: p, p)
        val lists = into.getOrPut(id) { mutableListOf() }
        for (typed in p.lists) {
            val name = listNamed(names, typed) ?: typed
            if (name !in names) names += name
            lists += name
        }
    }
    val labels = saved.mapNotNull { it.label }.toMutableSet()
    val room = (MAX_SAVED - saved.size).coerceAtLeast(0)
    val added = fresh.entries.take(room).map { (id, p) ->
        val next = p.withLists(into[id].orEmpty())
        if (next.label != null && !labels.add(next.label)) next.copy(label = null) else next
    }
    var updated = 0
    val kept = saved.map { p ->
        val all = (p.lists + into[importKey(p.place)].orEmpty()).distinct()
        if (all.size == p.lists.size) return@map p
        updated++
        p.withLists(all)
    }
    return MergedPlaces(if (added.isEmpty() && updated == 0) saved else kept + added, added.size, updated, fresh.size - added.size)
}

/** The place with the note and label of another copy of it, where it has none. */
private fun withMissing(p: SavedPlace, other: SavedPlace): SavedPlace {
    val labelled = if (p.label != null || p.ownLabel != null) p else other
    return p.copy(note = p.note ?: other.note, label = labelled.label, ownLabel = labelled.ownLabel)
}

/** The imported places that an import would add or put on a list. */
fun newPlaces(saved: List<SavedPlace>, imported: List<SavedPlace>): List<SavedPlace> {
    val before = saved.associateBy { importKey(it.place) }
    val after = mergePlaces(saved, imported).saved.associateBy { importKey(it.place) }
    return imported.filter { p -> importKey(p.place).let { before[it] == null || before[it] != after[it] } }
}

/**
 * The saved places after an import, how many of the imported ones were added, how many saved
 * already went on a list, how many didn't fit.
 */
data class MergedPlaces(val saved: List<SavedPlace>, val added: Int, val updated: Int, val skipped: Int)

/** A route as a GPX track (+ its waypoints), for bike computers, navigation apps, archive. */
fun toGPXRoute(name: String, shape: List<LngLat>, waypoints: List<Pair<String, LngLat>>): String {
    val wpts = waypoints.joinToString("\n") { (n, at) ->
        "  <wpt lat=\"${fixed(at.lat, 7)}\" lon=\"${fixed(at.lon, 7)}\">\n    <name>${xmlEscape(n)}</name>\n  </wpt>"
    }
    val pts = shape.joinToString("\n") { "      <trkpt lat=\"${fixed(it.lat, 6)}\" lon=\"${fixed(it.lon, 6)}\"/>" }
    return "${gpxHead()}  <metadata><name>${xmlEscape(name)}</name></metadata>\n$wpts\n  <trk>\n    <name>${xmlEscape(name)}</name>\n    <trkseg>\n$pts\n    </trkseg>\n  </trk>\n</gpx>\n"
}
