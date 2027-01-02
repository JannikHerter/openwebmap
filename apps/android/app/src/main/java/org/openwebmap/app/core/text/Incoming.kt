package org.openwebmap.app.core.text

import org.openwebmap.app.core.api.CHARGING_SOURCE_IDS
import org.openwebmap.app.core.api.MIN_AC_KW
import org.openwebmap.app.core.api.visitFrom
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.live.LiveLink
import org.openwebmap.app.core.live.parseLiveLink
import org.openwebmap.app.core.model.Charger
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.place.OVERTURE_ID
import org.openwebmap.app.core.place.overtureTagsFrom
import java.net.URLDecoder

/*
 * What another app hands over: a `geo:` link, a `google.navigation:` link (what Android Auto
 * and assistants send to navigation apps) or a shared text or link. Based on the web app's
 * lib/incoming.ts.
 */

/** Motorized two-wheelers use a vehicle option on the driving tab. */
enum class NavigationMode(val travelMode: TravelMode) {
    DRIVE(TravelMode.CAR), BIKE(TravelMode.BIKE), WALK(TravelMode.WALK), TWO_WHEELER(TravelMode.CAR),
}

sealed interface Incoming {
    /** A navigation mode asks for directions. Without one, show the place or search results. */
    data class Spot(val lngLat: LngLat, val name: String? = null, val navigation: NavigationMode? = null) : Incoming
    data class Query(val query: String, val navigation: NavigationMode? = null) : Incoming
    data object UnsupportedLink : Incoming

    /** Coordinates are already places. The user picks a match for each name in stop order. */
    data class SharedDirections(val stops: List<Place?>, val names: Map<Int, String>, val mode: String) : Incoming {
        val next: Int? get() = names.keys.minOrNull()
    }

    /** Someone's live location (`<server>/?live=…#k=…`); `link` null: a link of another server. */
    data class Live(val link: LiveLink?) : Incoming

    /** A place link of the web app (`?place=lon,lat&name=…&osm=n123&cat=…`). */
    data class Open(val place: Place) : Incoming

    /** Saved places sent from another device (`#import=…`, see Transfer.kt): added when the user says so. */
    data class Import(val value: String) : Incoming

    /** A list of places someone shared (`#list=…`, see SharedList.kt): shown on the map, saved when the user says so. */
    data class PlaceList(val value: String) : Incoming

    /**
     * A trip of the web app (`?dir=…&mode=…`, see Share.kt `directionsLink`): start (null: the
     * device's position), stops, destination; the web app's `mode`; the link's other parameters
     * for `routeOptionsFrom`; when to leave or arrive.
     */
    data class Directions(
        val stops: List<Place?>,
        val mode: String,
        val params: Map<String, String>,
        val timeMs: Long? = null,
        val arriveBy: Boolean = false,
    ) : Incoming
}

private val LIVE_LINK = Regex("\\bhttps?://\\S*[?&]live=[A-Za-z0-9_-]{16}\\S*", RegexOption.IGNORE_CASE)

/** A live location link in a shared text or an opened address: of our server, or of another one. */
fun liveIn(text: String, serverUrl: String): Incoming.Live? {
    val link = LIVE_LINK.find(text)?.value ?: return null
    return Incoming.Live(parseLiveLink(link, serverUrl))
}

/** A plain decimal number: not what else Kotlin's toDouble() reads ("52.37d", "1f", hex floats, "NaN"). */
private val DECIMAL_NUMBER = Regex("^[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?$")

private fun number(text: String?): Double? = text?.trim()?.takeIf(DECIMAL_NUMBER::matches)?.toDoubleOrNull()

private fun latLon(lat: String?, lon: String?): LngLat? {
    val a = number(lat) ?: return null
    val o = number(lon) ?: return null
    return LngLat(o, a).takeIf { it.isValid && !(a == 0.0 && o == 0.0) }
}

private fun decode(s: String) = runCatching { URLDecoder.decode(s, "UTF-8") }.getOrDefault(s)

/** Query parameters by name (first value wins), decoded; a malformed query gives none. */
private fun queryParams(query: String): Map<String, String> {
    val out = LinkedHashMap<String, String>()
    for (pair in query.split('&')) {
        if (pair.isEmpty()) continue
        val key = decode(pair.substringBefore('='))
        if (key !in out) out[key] = decode(pair.substringAfter('=', ""))
    }
    return out
}

private val OSM_PARAM = Regex("^([nwr])(\\d+)$")
private val CATEGORY_PARAM = Regex("^[a-z_:]+=[a-z0-9_;:-]+$", RegexOption.IGNORE_CASE)

/**
 * The place in a link of the web app (`https://…/?place=6.958,50.941&name=Kölner%20Dom&osm=w1`),
 * as its lib/url.ts reads it; null for any other link. Of any server: the link holds the place,
 * nothing is asked of that server.
 */
fun placeLinkIn(text: String): Incoming.Open? {
    val link = Regex("\\bhttps?://\\S*[?&]place=\\S*", RegexOption.IGNORE_CASE).find(text)?.value ?: return null
    val params = queryParams(link.substringBefore('#').substringAfter('?', ""))
    val value = params["place"] ?: return null
    val parts = value.split(',')
    if (parts.size != 2 || parts.any { it.isBlank() }) return null
    val lon = number(parts[0]) ?: return null
    val lat = number(parts[1]) ?: return null
    if (lon !in -180.0..180.0 || lat !in -90.0..90.0) return null
    val name = params["name"]?.take(MAX_NAME)?.ifBlank { null }
    val osm = params["osm"]?.let(OSM_PARAM::find)
    val osmType = osm?.let { mapOf("n" to "node", "w" to "way", "r" to "relation").getValue(it.groupValues[1]) }
    val osmId = osm?.groupValues?.get(2)?.toLongOrNull()
    // a place from Overture Maps: its source for the card, its id as search gives it
    val overture = if (osmId == null && name != null) overtureTagsFrom(params) else null
    val overtureId = overture?.get(OVERTURE_ID)
    return Incoming.Open(
        Place(
            id = when {
                osmType != null && osmId != null -> "${osm.groupValues[1]}$osmId"
                overtureId != null -> "overture:$overtureId"
                else -> "pin:$value"
            },
            name = name ?: "%.5f, %.5f".format(java.util.Locale.ROOT, lat, lon),
            lngLat = LngLat(lon, lat),
            // the category decides the icon and e.g. whether a station shows departures
            category = params["cat"]?.takeIf(CATEGORY_PARAM::matches),
            osmType = osmType.takeIf { osmId != null },
            osmId = osmId.takeIf { osmType != null },
            isPin = osmId == null && name == null,
            approximate = params["approx"] == "1",
            tags = overture.orEmpty(),
        ),
    )
}

private val WEB_MODES = setOf("auto", "bicycle", "pedestrian", "transit")

/** At most a start, 25 stops and a destination, as the app plans them. */
private const val MAX_STOPS = 27

/** Web: lib/tripNames.ts. An old link can contain a literal "%7C". */
private fun tripNamesFrom(params: Map<String, String>, count: Int): List<String> {
    val raw = params["names"].orEmpty()
    var names = raw.split('|')
    if (params["nameEsc"] != "1") {
        if (names.size <= count) return names
        // Older links joined trimmed names. Recover spaced bars only if all slots line up.
        names = raw.replace("%", "%25").replace(" | ", " %7C ").split('|')
    }
    if (names.size != count) return emptyList()
    return names.map { it.replace("%7C", "|").replace("%25", "%") }
}

private fun chargerFrom(value: String): Charger? {
    val source = value.substringBefore(':')
    if (source !in CHARGING_SOURCE_IDS) return null
    val kw = number(value.substringAfter(':', "")) ?: return null
    return if (kw.isFinite() && kw >= MIN_AC_KW) Charger(source, kw) else null
}

/**
 * The trip in a link of the web app (`https://…/?dir=6.95,50.94;6.97,50.93&names=A|B&mode=auto`),
 * as its lib/url.ts reads it; null for any other link, or one without a destination. Of any
 * server, like a place link.
 */
fun directionsLinkIn(text: String): Incoming.Directions? {
    val link = Regex("\\bhttps?://\\S*[?&]dir=\\S*", RegexOption.IGNORE_CASE).find(text)?.value ?: return null
    val params = queryParams(link.substringBefore('#').substringAfter('?', ""))
    val parts = params["dir"]?.split(';')?.takeIf { it.size in 2..MAX_STOPS } ?: return null
    val names = tripNamesFrom(params, parts.size)
    val approximate = params["approx"].orEmpty().split(',')
    // chgKw follows chg, including empty slots. Match both before dropping broken waypoints.
    val powers = params["chgKw"].orEmpty().split(',')
    val charging = mutableMapOf<Int, Charger?>()
    params["chg"].orEmpty().split(',').forEachIndexed { j, raw ->
        val i = raw.toIntOrNull() ?: return@forEachIndexed
        if (i in 1 until parts.lastIndex) charging[i] = powers.getOrNull(j)?.let(::chargerFrom)
    }
    val stops = parts.mapIndexed { i, part ->
        val xy = part.split(',')
        if (xy.size != 2 || xy.any { it.isBlank() }) return@mapIndexed null
        val lon = number(xy[0])
        val lat = number(xy[1])
        if (lon == null || lat == null || lon !in -180.0..180.0 || lat !in -90.0..90.0) return@mapIndexed null
        Place(
            id = "pin:$part",
            name = names.getOrNull(i)?.take(MAX_NAME)?.ifBlank { null } ?: "%.5f, %.5f".format(java.util.Locale.ROOT, lat, lon),
            lngLat = LngLat(lon, lat),
            isPin = true,
            category = "amenity=charging_station".takeIf { i in charging },
            charger = charging[i],
            approximate = i.toString() in approximate,
            visit = visitFrom(params, i).takeIf { i > 0 },
        )
    }
    // the app plans to a destination; stops on the way that aren't places are left out
    if (stops.last() == null) return null
    val time = params["at"]?.let { runCatching { java.time.Instant.parse(it).toEpochMilli() }.getOrNull() }
    return Incoming.Directions(
        stops = listOf(stops.first()) + stops.drop(1).dropLast(1).filterNotNull() + stops.last(),
        mode = params["mode"]?.takeIf { it in WEB_MODES } ?: "auto",
        params = params,
        timeMs = time,
        arriveBy = params["arrive"] == "1" && time != null,
    )
}

/** Names from other apps are shown as titles: bounded. */
private const val MAX_NAME = 120

private val GEO = Regex("^geo:([^?]*)(?:\\?(.*))?$", RegexOption.IGNORE_CASE)
private val LABELLED = Regex("^(-?[\\d.]+)\\s*,\\s*(-?[\\d.]+)\\s*(?:\\((.*)\\))?$")

/** `geo:52.37,4.89`, `geo:0,0?q=52.37,4.89(Dam)`, `geo:0,0?q=Damrak 1 Amsterdam` (RFC 5870 + Android). */
fun parseGeoUri(uri: String): Incoming? {
    val m = GEO.find(uri.trim()) ?: return null
    val coords = m.groupValues[1]
    val q = queryParams(m.groupValues[2])["q"]?.trim().orEmpty()
    // "q=lat,lon(Label)": the spot and its name
    LABELLED.find(q)?.let { l ->
        latLon(l.groupValues[1], l.groupValues[2])?.let { at ->
            return Incoming.Spot(at, l.groupValues[3].trim().take(MAX_NAME).ifEmpty { null })
        }
    }
    val parts = coords.substringBefore(';').split(',')
    val at = latLon(parts.getOrNull(0), parts.getOrNull(1))
    if (q.isNotEmpty()) return if (at != null) Incoming.Spot(at, q.take(MAX_NAME)) else Incoming.Query(q.take(200))
    return at?.let { Incoming.Spot(it) }
}

private val NAVIGATION = Regex("^google\\.navigation:(.*)$", RegexOption.IGNORE_CASE)

/** `google.navigation:q=52.37,4.89`, `google.navigation:q=Damrak+1+Amsterdam&mode=d`. */
fun parseNavigationUri(uri: String): Incoming? {
    val m = NAVIGATION.find(uri.trim()) ?: return null
    val params = queryParams(m.groupValues[1].removePrefix("//").removePrefix("?"))
    val q = params["q"]?.trim().orEmpty()
    if (q.isEmpty()) return null
    val mode = when (params["mode"]) {
        "b" -> NavigationMode.BIKE
        "w" -> NavigationMode.WALK
        "l" -> NavigationMode.TWO_WHEELER
        else -> NavigationMode.DRIVE // "d" is the default, also for unknown values
    }
    LABELLED.find(q)?.let { l ->
        latLon(l.groupValues[1], l.groupValues[2])?.let { at ->
            return Incoming.Spot(at, l.groupValues[3].trim().take(MAX_NAME).ifEmpty { null }, mode)
        }
    }
    return Incoming.Query(q.take(200), mode)
}

private val PLACE_IN_PATH = Regex("!3d(-?\\d+\\.\\d+)!4d(-?\\d+\\.\\d+)")
private val AT_IN_PATH = Regex("@(-?\\d+\\.\\d+),(-?\\d+\\.\\d+)")
private val PAIR = Regex("^\\s*(-?\\d+\\.\\d+)\\s*,\\s*(-?\\d+\\.\\d+)\\s*$")
private val MAP_HASH = Regex("map=\\d+(?:\\.\\d+)?/(-?\\d+\\.\\d+)/(-?\\d+\\.\\d+)")

/**
 * Coordinates in a map link from another app: Google Maps (`/@lat,lon,17z`, `?q=lat,lon`,
 * `!3dlat!4dlon`), Apple Maps (`/place?coordinate=`, `ll=`), OpenStreetMap (`mlat`/`mlon`,
 * `#map=z/lat/lon`), OsmAnd (`pin=`). Short links need a server lookup: null.
 */
fun coordinatesInLink(link: String): LngLat? {
    if (!Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(link)) return null
    val hash = link.substringAfter('#', "")
    val beforeHash = link.substringBefore('#')
    val path = beforeHash.substringBefore('?')
    val params = queryParams(beforeHash.substringAfter('?', ""))
    val coordinate = params["coordinate"]
    if (coordinate != null && path.equals("https://maps.apple.com/place", ignoreCase = true)) {
        val point = PAIR.find(coordinate) ?: return null
        return latLon(point.groupValues[1], point.groupValues[2])
    }
    PLACE_IN_PATH.find(path)?.let { return latLon(it.groupValues[1], it.groupValues[2]) }
    AT_IN_PATH.find(path)?.let { return latLon(it.groupValues[1], it.groupValues[2]) }
    for (key in listOf("q", "ll", "query", "pin", "daddr", "destination")) {
        val m = params[key]?.let(PAIR::find) ?: continue
        return latLon(m.groupValues[1], m.groupValues[2])
    }
    latLon(params["mlat"], params["mlon"])?.let { return it }
    MAP_HASH.find(hash)?.let { return latLon(it.groupValues[1], it.groupValues[2]) }
    return null
}

private val URL_IN_TEXT = Regex("https?://\\S+", RegexOption.IGNORE_CASE)
// Includes /maps/dir/A/B/@lat,lon,14z, which has no documented fields: unsupported, where the
// map centre it ends with would otherwise pass for the shared spot.
private val MAPS_DIRECTIONS = Regex("""https?://(?:(?:www|maps)\.)?google\.[a-z]{2,3}(?:\.[a-z]{2})?/maps/dir(?:[/?#].*)?""", RegexOption.IGNORE_CASE)

/** The phone's directions editor allows this many intermediate stops. */
const val MAX_VIA_STOPS = 8

/** Read the explicit directions fields locally. Never turn a broken trip into a single pin. */
private fun sharedDirections(link: String): Incoming {
    val params = queryParams(link.substringBefore('#').substringAfter('?', ""))
    val mode = when (params["travelmode"]) {
        "driving", null -> "auto"
        "walking" -> "pedestrian"
        "bicycling" -> "bicycle"
        "transit" -> "transit"
        else -> return Incoming.UnsupportedLink
    }
    val via = params["waypoints"]?.split('|').orEmpty()
    // The transit planner only uses the two endpoints.
    if (via.size > MAX_VIA_STOPS || (mode == "transit" && via.isNotEmpty())) return Incoming.UnsupportedLink
    val destination = params["destination"] ?: return Incoming.UnsupportedLink
    val names = mutableMapOf<Int, String>()
    val stops = (listOf(params["origin"]) + via + destination).mapIndexed { i, raw ->
        val value = raw?.trim() ?: return@mapIndexed null // omitted origin: current location
        if (value.length !in 1..200 || URL_IN_TEXT.containsMatchIn(value)) return Incoming.UnsupportedLink
        val pair = value.split(',')
        val lat = number(pair.getOrNull(0))
        val lon = number(pair.getOrNull(1))
        if (pair.size == 2 && lat != null && lon != null) {
            val at = LngLat(lon, lat)
            if (!at.isValid) return Incoming.UnsupportedLink
            Place(id = "pin:$lon,$lat", name = value, lngLat = at, isPin = true)
        } else {
            names[i] = value
            null
        }
    }
    return Incoming.SharedDirections(stops, names, mode)
}

/** A shared title, text and link, as a share intent carries them. */
fun parseShared(title: String, text: String, link: String = ""): Incoming? {
    val links = (listOf(link) + URL_IN_TEXT.findAll(text).map { it.value }).filter { it.isNotEmpty() }
    links.firstOrNull(MAPS_DIRECTIONS::matches)?.let { return sharedDirections(it) }
    val words = URL_IN_TEXT.replace(text, " ")
    // the first line is the name in what map apps share ("Kölner Dom\nDomkloster 4, …\nhttps://…")
    val firstLine = words.lines().map { it.trim() }.firstOrNull { it.isNotEmpty() }.orEmpty()
    val name = title.trim().ifEmpty { firstLine }.take(120)
    for (l in links) {
        if (l.startsWith("geo:", ignoreCase = true)) parseGeoUri(l)?.let { return it }
        coordinatesInLink(l)?.let { return Incoming.Spot(it, name.ifEmpty { null }) }
    }
    parseCoordinates(words.trim())?.let { return Incoming.Spot(it, title.trim().ifEmpty { null }) }
    // a plus code: a full one is the spot, a short one ("9V5P+X3 Amsterdam") is searched for
    // with its line, which names the town it is near
    for (line in words.lines()) {
        val plus = findPlusCode(line) ?: continue
        if (!plus.full) return Incoming.Query(line.trim().take(200))
        // named by the title, or the first line ("Rijksmuseum\n9F469V5P+X3")
        val label = if (line.trim() == firstLine) title.trim() else name
        plusCodeSpot(plus.code)?.let { return Incoming.Spot(it, label.ifEmpty { null }) }
    }
    if (text.trim().startsWith("geo:", ignoreCase = true)) return parseGeoUri(text.trim())
    // A caption can be searched. An unreadable link (including one repeated as the subject)
    // stays on the device.
    val query = firstLine.ifEmpty { URL_IN_TEXT.replace(title, " ").trim() }.take(200)
    if (query.isNotEmpty()) return Incoming.Query(query)
    return if (links.isNotEmpty() || URL_IN_TEXT.containsMatchIn(title)) Incoming.UnsupportedLink else null
}
