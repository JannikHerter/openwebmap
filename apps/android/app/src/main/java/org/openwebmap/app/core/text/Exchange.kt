package org.openwebmap.app.core.text

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.put
import org.openwebmap.app.core.api.SavedConnection
import org.openwebmap.app.core.api.connectionJson
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.MAX_NOTE
import org.openwebmap.app.core.model.MAX_OWN_LABEL
import org.openwebmap.app.core.model.MAX_SAVED
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.model.cleanName
import org.openwebmap.app.core.model.listNamed
import org.openwebmap.app.core.model.listNames
import org.openwebmap.app.core.model.lists
import org.openwebmap.app.core.model.withLists
import org.openwebmap.app.core.place.OVERTURE_ID
import org.openwebmap.app.core.place.overtureRef
import org.openwebmap.app.core.place.overtureTagsFromRef
import java.util.Locale
import kotlin.math.abs

/*
 * Export/import of saved places, a port of the web app's lib/exchange.ts. There are no
 * accounts, so files are how people back up their places or move them to another device or app
 * (the web app, Organic Maps, OsmAnd, … read GPX/KML). Imported files are untrusted: only names,
 * coordinates and the few fields below are taken, never markup.
 */

private val OSM_LETTERS = mapOf("node" to "n", "way" to "w", "relation" to "r")
private val OSM_TYPES = mapOf("n" to "node", "w" to "way", "r" to "relation")

@OptIn(ExperimentalSerializationApi::class)
private val pretty = Json {
    prettyPrint = true
    prettyPrintIndent = "  "
}

private fun labelText(label: PlaceLabel) = label.name.lowercase(Locale.ROOT)

/**
 * All that the user saved, for another device: the places as features, and the pinned trips
 * (`readPins`) and saved connections (`connectionsIn`) beside them, where other apps and older versions pass over them.
 */
fun toGeoJSON(places: List<SavedPlace>, trips: List<String> = emptyList(), connections: List<SavedConnection> = emptyList()): String = pretty.encodeToString(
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
                                    p.category?.let { put("category", it) }
                                    val letter = OSM_LETTERS[p.osmType]
                                    if (letter != null && p.osmId != null) put("osm", "$letter${p.osmId}")
                                    // a place from Overture Maps: "<source>/<id>"
                                    overtureRef(p)?.let { put("overture", it) }
                                    s.note?.let { put("note", it) }
                                    // (several lists: the first in `list`, which is all that older versions read)
                                    s.list?.let { put("list", it) }
                                    if (s.moreLists.isNotEmpty()) put("moreLists", buildJsonArray { s.moreLists.forEach { add(JsonPrimitive(it)) } })
                                    s.label?.let { put("label", labelText(it)) }
                                    s.ownLabel?.let { put("ownLabel", it) }
                                },
                            )
                        },
                    )
                }
            },
        )
        if (trips.isNotEmpty()) put("trips", buildJsonArray { trips.forEach { add(JsonPrimitive(it)) } })
        if (connections.isNotEmpty()) put("connections", buildJsonArray { connections.forEach { add(connectionJson(it)) } })
    },
)

private fun xmlEscape(text: String) = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

private fun fixed(d: Double, digits: Int) = "%.${digits}f".format(Locale.ROOT, d)

private const val GPX_HEAD = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<gpx version=\"1.1\" creator=\"OpenWebMap\" xmlns=\"http://www.topografix.com/GPX/1/1\">\n"

fun toGPX(places: List<SavedPlace>): String {
    val wpts = places.joinToString("\n") { s ->
        val p = s.place
        val cmt = s.note?.let { "\n    <cmt>${xmlEscape(it)}</cmt>" }.orEmpty()
        val desc = p.address?.let { "\n    <desc>${xmlEscape(it)}</desc>" }.orEmpty()
        "  <wpt lat=\"${fixed(p.lngLat.lat, 7)}\" lon=\"${fixed(p.lngLat.lon, 7)}\">\n    <name>${xmlEscape(p.name)}</name>$cmt$desc\n  </wpt>"
    }
    return "$GPX_HEAD$wpts\n</gpx>\n"
}

/** A plain decimal ("50.94", "-1e-3"); not Kotlin's "1d", "0x1p3", "NaN" or "Infinity". */
private val DECIMAL_NUMBER = Regex("^[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?$")

private fun number(text: String?): Double? = text?.trim()?.takeIf(DECIMAL_NUMBER::matches)?.toDoubleOrNull()

private val CDATA = Regex("<!\\[CDATA\\[([\\s\\S]*?)]]>")
private val NUMERIC_ENTITY = Regex("&#(\\d+);")

private fun xmlUnescape(text: String): String = text
    .replace(CDATA, "$1")
    .replace("&lt;", "<")
    .replace("&gt;", ">")
    .replace("&quot;", "\"")
    .replace("&apos;", "'")
    .replace(NUMERIC_ENTITY) { m -> m.groupValues[1].toIntOrNull()?.takeIf { it in 1..0x10FFFF }?.let { String(Character.toChars(it)) } ?: "" }
    .replace("&amp;", "&")
    .trim()

private fun valid(lon: Double, lat: Double) = lon.isFinite() && lat.isFinite() && abs(lon) <= 180 && abs(lat) <= 90

private fun makePlace(
    lon: Double,
    lat: Double,
    name: String?,
    address: String? = null,
    category: String? = null,
    osm: Pair<String, Long>? = null,
    overture: Map<String, String>? = null,
    note: String? = null,
    lists: List<String> = emptyList(),
    label: PlaceLabel? = null,
    ownLabel: String? = null,
): SavedPlace {
    val clean = name.orEmpty().replace(Regex("\\s+"), " ").trim().take(200)
    val place = Place(
        id = osm?.let { "${OSM_LETTERS[it.first]}${it.second}" }
            ?: overture?.get(OVERTURE_ID)?.let { "overture:$it" }
            ?: "pin:${fixed(lon, 6)},${fixed(lat, 6)}",
        name = clean.ifEmpty { "${fixed(lat, 5)}, ${fixed(lon, 5)}" },
        lngLat = LngLat(lon, lat),
        address = address,
        category = category,
        osmType = osm?.first,
        osmId = osm?.second,
        tags = overture.orEmpty(),
    )
    return SavedPlace(place, label, note, ownLabel = ownLabel.takeIf { label == null }).withLists(lists)
}

private fun JsonElement?.string(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content

private fun fromGeoJSON(data: JsonElement): List<SavedPlace> {
    val obj = data as? JsonObject ?: return emptyList()
    val features = if (obj["type"].string() == "FeatureCollection") (obj["features"] as? JsonArray).orEmpty() else listOf(obj)
    val out = ArrayList<SavedPlace>()
    for (f in features) {
        val feature = f as? JsonObject ?: continue
        val geometry = feature["geometry"] as? JsonObject ?: continue
        if (geometry["type"].string() != "Point") continue
        val coordinates = geometry["coordinates"] as? JsonArray ?: continue
        val lon = (coordinates.getOrNull(0) as? JsonPrimitive)?.doubleOrNull ?: continue
        val lat = (coordinates.getOrNull(1) as? JsonPrimitive)?.doubleOrNull ?: continue
        if (!valid(lon, lat)) continue
        val props = feature["properties"] as? JsonObject ?: JsonObject(emptyMap())
        val osm = props["osm"].string()?.let { Regex("^([nwr])(\\d+)$").find(it) }
            ?.let { m -> m.groupValues[2].toLongOrNull()?.let { OSM_TYPES.getValue(m.groupValues[1]) to it } }
        out += makePlace(
            lon,
            lat,
            props["name"].string() ?: props["title"].string(),
            address = props["address"].string()?.take(300),
            category = props["category"].string()?.take(100),
            osm = osm,
            overture = if (osm == null) overtureTagsFromRef(props["overture"].string()) else null,
            note = props["note"].string()?.trim()?.ifEmpty { null }?.take(MAX_NOTE),
            lists = (listOf(props["list"]) + (props["moreLists"] as? JsonArray).orEmpty())
                .mapNotNull { it.string()?.let(::cleanName)?.ifEmpty { null } },
            label = when (props["label"].string()) {
                "home" -> PlaceLabel.HOME
                "work" -> PlaceLabel.WORK
                else -> null
            },
            ownLabel = props["ownLabel"].string()?.let { cleanName(it, MAX_OWN_LABEL) }?.ifEmpty { null },
        )
    }
    return out
}

private fun tagText(xml: String, tag: String): String? =
    Regex("<$tag(?:\\s[^>]*)?>([\\s\\S]*?)</$tag>", RegexOption.IGNORE_CASE).find(xml)?.let { xmlUnescape(it.groupValues[1]) }

private fun attr(tag: String, name: String): Double =
    number(Regex("\\s$name\\s*=\\s*[\"']([^\"']+)[\"']", RegexOption.IGNORE_CASE).find(tag)?.groupValues?.get(1)) ?: Double.NaN

private val WPT = Regex("<wpt\\b([^>]*)>([\\s\\S]*?)</wpt>|<wpt\\b([^>]*)/>", RegexOption.IGNORE_CASE)

private fun fromGPX(xml: String): List<SavedPlace> = WPT.findAll(xml).mapNotNull { m ->
    val head = m.groups[1]?.value ?: m.groups[3]?.value.orEmpty()
    val lat = attr(head, "lat")
    val lon = attr(head, "lon")
    if (!valid(lon, lat)) return@mapNotNull null
    val body = m.groups[2]?.value.orEmpty()
    makePlace(
        lon,
        lat,
        tagText(body, "name"),
        address = tagText(body, "desc")?.ifEmpty { null }?.take(300),
        note = tagText(body, "cmt")?.ifEmpty { null }?.take(MAX_NOTE),
    )
}.toList()

private val PLACEMARK = Regex("<Placemark\\b[^>]*>([\\s\\S]*?)</Placemark>", RegexOption.IGNORE_CASE)
private val POINT = Regex("<Point\\b[^>]*>([\\s\\S]*?)</Point>", RegexOption.IGNORE_CASE)

private fun fromKML(xml: String): List<SavedPlace> = PLACEMARK.findAll(xml).mapNotNull { m ->
    val body = m.groupValues[1]
    val point = POINT.find(body)?.groupValues?.get(1) ?: return@mapNotNull null
    val coords = tagText(point, "coordinates") ?: return@mapNotNull null
    val parts = coords.split(",").map { number(it) }
    val lon = parts.getOrNull(0) ?: return@mapNotNull null
    val lat = parts.getOrNull(1) ?: return@mapNotNull null
    if (!valid(lon, lat)) return@mapNotNull null
    makePlace(lon, lat, tagText(POINT.replaceFirst(body, ""), "name"))
}.toList()

/** Places from a GeoJSON, GPX or KML file: all of them, `mergePlaces` says how many fit. */
fun parsePlaces(text: String): List<SavedPlace> {
    val trimmed = text.trimStart()
    return when {
        trimmed.startsWith("{") -> runCatching { fromGeoJSON(Json.parseToJsonElement(trimmed)) }.getOrDefault(emptyList())
        Regex("<gpx\\b", RegexOption.IGNORE_CASE).containsMatchIn(trimmed) -> fromGPX(trimmed)
        Regex("<kml\\b", RegexOption.IGNORE_CASE).containsMatchIn(trimmed) -> fromKML(trimmed)
        else -> emptyList()
    }
}

/**
 * Points of the track in a GPX file, in order; a route (`rtept`) only if there is no track,
 * since files often carry both for the same way.
 */
fun parseTrack(text: String): List<LngLat> {
    val track = pointsOf(text, "trkpt")
    return if (track.size >= 2) track else pointsOf(text, "rtept")
}

private val LAT_ATTR = Regex("\\blat\\s*=\\s*[\"']([^\"']+)[\"']", RegexOption.IGNORE_CASE)
private val LON_ATTR = Regex("\\blon\\s*=\\s*[\"']([^\"']+)[\"']", RegexOption.IGNORE_CASE)

private fun pointsOf(text: String, tag: String): List<LngLat> =
    Regex("<$tag\\b([^>]*)>?", RegexOption.IGNORE_CASE).findAll(text).mapNotNull { m ->
        val attrs = m.groupValues[1]
        val lat = number(LAT_ATTR.find(attrs)?.groupValues?.get(1)) ?: return@mapNotNull null
        val lon = number(LON_ATTR.find(attrs)?.groupValues?.get(1)) ?: return@mapNotNull null
        LngLat(lon, lat).takeIf { valid(lon, lat) }
    }.toList()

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
        if (id !in ids) fresh.getOrPut(id) { p }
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
    return "$GPX_HEAD  <metadata><name>${xmlEscape(name)}</name></metadata>\n$wpts\n  <trk>\n    <name>${xmlEscape(name)}</name>\n    <trkseg>\n$pts\n    </trkseg>\n  </trk>\n</gpx>\n"
}
