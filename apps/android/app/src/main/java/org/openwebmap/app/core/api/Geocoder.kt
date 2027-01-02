package org.openwebmap.app.core.api

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceAddr
import org.openwebmap.app.core.model.isCarCharger
import org.openwebmap.app.core.text.kindLabel
import org.openwebmap.app.core.text.servesFood
import org.openwebmap.app.core.text.streetLine
import org.openwebmap.app.core.text.townLine
import java.text.Normalizer
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt

/*
 * Search (/api/search: our geocoder with Photon's API). A port of the web app's
 * apps/web/src/search/photon.ts: the same requests and the same merging of local and far
 * results, so a query gives the same list on the phone, in the car and in the browser.
 */

@Serializable
internal data class PhotonProperties(
    val osm_type: String? = null,
    val osm_id: Long? = null,
    val osm_key: String? = null,
    val osm_value: String? = null,
    val type: String? = null,
    val name: String? = null,
    val local_name: String? = null,
    val housenumber: String? = null,
    val street: String? = null,
    val street_names: List<String>? = null,
    val other_names: List<String>? = null,
    val postcode: String? = null,
    val city: String? = null,
    val district: String? = null,
    val locality: String? = null,
    val county: String? = null,
    val state: String? = null,
    val country: String? = null,
    val countrycode: String? = null,
    val extent: List<Double>? = null,
    val extra: Map<String, String>? = null,
)

@Serializable
internal data class PhotonGeometry(val coordinates: List<Double> = emptyList())

@Serializable
internal data class PhotonFeature(val geometry: PhotonGeometry, val properties: PhotonProperties)

@Serializable
internal data class PhotonResponse(
    val features: List<PhotonFeature> = emptyList(),
    /** The query is the word for a kind of place ("museum", in any language): only when it is. */
    val kind_word: Boolean? = null,
    // Optional on a nearby search. An unfamiliar value mustn't invalidate a custom server's places.
    val radius_km: JsonElement? = null,
    /** Of a search along a line: how many places there are, and whether all of it was searched. */
    val total: Int? = null,
    val complete: Boolean? = null,
)

/** When a region is available for fallback, SearchHttp has already decoded the server's reply. */
internal class CheckedSearchResponse(response: HttpResponse, val data: PhotonResponse) :
    HttpResponse(response.status, response.body, response.local)

private fun HttpResponse.searchData(): PhotonResponse =
    if (this is CheckedSearchResponse) data else lenientJson.decodeFromString<PhotonResponse>(body)

internal val lenientJson = Json {
    ignoreUnknownKeys = true
    isLenient = true
    explicitNulls = false
    coerceInputValues = true
}

private val OSM_TYPES = mapOf("N" to "node", "W" to "way", "R" to "relation")

/**
 * Languages the search index is built with (scripts/data/import-geocoder.sh). It answers any other,
 * or one it doesn't have yet, with the names on the map.
 */
val SEARCH_LANGUAGES = setOf("de", "nl", "en", "fr", "es", "it", "pl", "pt", "cs", "da", "sv")

private val OSM_SEPARATOR = Regex("\\s*;\\s*")

/** OSM's list values as text: "Bahnhofsgarage;Konzerthausgarage" → "Bahnhofsgarage / Konzerthausgarage". */
fun tidyName(name: String): String = (if (';' in name) name.replace(OSM_SEPARATOR, " / ") else name).trim()

/**
 * A place (not an address or a street) whose address has no house number: the street is the
 * geocoder's guess, the nearest named way (the Rijksmuseum's area has no `addr:*`; its nearest
 * street is Paulus Potterstraat, its address Museumstraat 1). Shown as "near Paulus
 * Potterstraat", not as if it were the address. Web: `isNearStreet` in search/photon.ts.
 */
internal fun isNearStreet(p: PhotonProperties): Boolean = p.type == "house" && p.street != null && p.housenumber == null

// Many rows share a country. Only retain names for two-letter codes and the app's languages.
private val countryNames = ConcurrentHashMap<Pair<String, String>, String>()

internal fun countryName(code: String, language: String): String {
    fun localized() = Locale.Builder().setRegion(code).build().getDisplayCountry(Locale.forLanguageTag(language))
    return if (language in SEARCH_LANGUAGES) countryNames.computeIfAbsent(code to language) { localized() } else localized()
}

internal fun formatAddress(p: PhotonProperties, language: String, nearStreet: (String) -> String = { "near $it" }): String {
    val parts = ArrayList<String>(5)
    fun add(part: String?) {
        if (!part.isNullOrEmpty() && part != p.name && part !in parts) parts += part
    }
    add(if (isNearStreet(p)) nearStreet(p.street!!) else streetLine(p.countrycode, p.street, p.housenumber))
    add(townLine(p.countrycode, p.postcode, p.city ?: p.locality ?: p.district))
    if (p.city == null && p.street == null) {
        add(p.county)
        add(p.state)
    }
    // the own-language query answers "Deutschland" in an English UI
    // (a country code that is none, "Germany": the answer's own country name)
    val code = p.countrycode?.takeIf { it.length == 2 && it.all { c -> c in 'A'..'Z' || c in 'a'..'z' } }?.uppercase(Locale.ROOT)
    val country = code?.let { countryName(it, language) }?.takeIf { it.isNotEmpty() && it != code }
    add(country ?: p.country)
    return parts.joinToString(", ")
}

private val FACILITIES = setOf("amenity=drinking_water", "amenity=toilets", "amenity=atm", "leisure=playground")

internal fun placeFromPhoton(f: PhotonFeature, language: String, nearStreet: (String) -> String = { "near $it" }): Place? {
    val p = f.properties
    val lon = f.geometry.coordinates.getOrNull(0) ?: return null
    val lat = f.geometry.coordinates.getOrNull(1) ?: return null
    val category = if (p.osm_key != null && p.osm_value != null) "${p.osm_key}=${p.osm_value}" else null
    val name = tidyName(
        p.name
            ?: category?.takeIf { p.housenumber.isNullOrEmpty() && it in FACILITIES }?.let { kindLabel(it, language) }
            ?: streetLine(p.countrycode, p.street, p.housenumber).ifEmpty { null }
            ?: p.city ?: p.country ?: "?",
    )
    val osmType = p.osm_type?.let { OSM_TYPES[it] }
    val hasOsm = osmType != null && p.osm_id != null
    // (an Overture place by its own id: stays the same bookmark when the data is rebuilt)
    val overture = p.extra?.get("overture:id")
    return Place(
        id = when {
            hasOsm -> "${p.osm_type}${p.osm_id}"
            overture != null -> "overture:$overture"
            else -> "$lon,$lat"
        },
        name = name,
        localName = p.local_name?.let(::tidyName)?.takeIf {
            it.isNotBlank() && normalize(it).replace(SPACES, " ") != normalize(name).replace(SPACES, " ")
        },
        lngLat = LngLat(lon, lat),
        address = formatAddress(p, language, nearStreet).ifEmpty { null },
        addr = PlaceAddr(p.street, p.housenumber, p.postcode, p.city ?: p.locality)
            .takeIf { it.street != null || it.housenumber != null || it.postcode != null || it.city != null },
        streetNames = p.street_names.orEmpty(),
        otherNames = p.other_names.orEmpty(),
        category = category,
        osmType = if (hasOsm) osmType else null,
        osmId = if (hasOsm) p.osm_id else null,
        tags = p.extra.orEmpty(),
        // Photon's extent is [minLon, maxLat, maxLon, minLat]
        bbox = p.extent?.takeIf { it.size == 4 }?.let { (w, n, e, s) -> listOf(w, s, e, n) },
        // Photon has no type for the municipality of many cities, most of Poland's: Łódź is "other", and a
        // village called so a "city"
        kind = if (p.type == "other" && category == "boundary=administrative") "city" else p.type,
        // (the geocoder says "" where it doesn't know it)
        country = p.countrycode?.lowercase(Locale.ROOT)?.ifEmpty { null },
        state = p.state?.ifEmpty { null },
        city = p.city?.takeIf { it != name },
    )
}

/** Photon types of places people search for by name from far away. */
private val MAJOR_KINDS = setOf("city", "state", "country")
internal val SETTLEMENT_KINDS = MAJOR_KINDS + setOf("county", "district", "locality")

/** The first city, town or district among search results, else the first result: the town a short plus code names (web: `firstSettlement`). */
fun firstSettlement(places: List<Place>): Place? = places.firstOrNull { it.kind in SETTLEMENT_KINDS } ?: places.firstOrNull()

private val DIACRITICS = Regex("[\\u0300-\\u036f]")

internal fun normalize(s: String): String {
    val lower = s.lowercase(Locale.ROOT)
    if (lower.all { it.code < 128 }) return lower
    return DIACRITICS.replace(Normalizer.normalize(lower, Normalizer.Form.NFKD), "")
}

/** `q` as whole word(s) in `text` (both normalized): "kolner zoo" has "zoo", "zoobrucke" not. */
private fun wholeWord(text: String, q: String): Boolean {
    fun boundary(ch: Char?) = ch == null || !ch.isLetterOrDigit()
    var at = text.indexOf(q)
    while (at >= 0) {
        if (boundary(text.getOrNull(at - 1)) && boundary(text.getOrNull(at + q.length))) return true
        at = text.indexOf(q, at + 1)
    }
    return false
}

/** Allow one spelling difference ("Cruyff" / "Cruijff"). Keep short qualifiers and numbers exact. */
private fun closeSpelling(typed: List<String>, name: List<String>): Boolean {
    if (typed.isEmpty() || typed.size != name.size) return false
    var changed = false
    for (i in typed.indices) {
        val a = typed[i]
        val b = name[i]
        if (a == b) continue
        val n = minOf(a.length, b.length)
        if (changed || n < 5 || a.any(Char::isDigit) || b.any(Char::isDigit)) return false
        val start = a.commonPrefixWith(b).length
        val end = minOf(n - start, a.commonSuffixWith(b).length)
        if (maxOf(a.length, b.length) - start - end > 2) return false
        changed = true
    }
    return true
}

private val PART_OF_STATION = setOf(
    "railway=site", "railway=platform", "public_transport=platform",
    "public_transport=stop_position", "railway=stop", "railway=subway_entrance",
    "railway=train_station_entrance", "railway=yard", "railway=service_station",
    "building=train_station",
)
internal val STATION = setOf("railway=station", "public_transport=station")
private const val STATION_M = 500.0
private val WIKIDATA_ITEM = Regex("Q[0-9]+")

/**
 * A historic station can be a former one. Match only the same Wikidata item nearby, even
 * when the working station uses a shorter name ("Hbf"). Web: stationsForListings.
 */
private fun stationsForListings(
    places: List<Place>,
    stations: List<Place> = places.filter { it.category in STATION },
): List<Place> {
    fun listed(p: Place) = p.category == "historic=railway_station"
    if (stations.isEmpty() || places.none(::listed)) return places
    return places.map { p ->
        val item = p.tags["wikidata"]
        if (!listed(p) || item == null || !WIKIDATA_ITEM.matches(item)) p
        else stations.firstOrNull {
            it.tags["wikidata"] == item && distanceM(it.lngLat, p.lngLat) < STATION_M
        } ?: p
    }.distinct()
}

/**
 * What has a station's name because it is part of the station: its building, its heritage
 * listing, its stops, platforms and entrances, its railway land, the bus station and taxi rank
 * in front of it. Not a landmark the station is named after (Brandenburger Tor, Museumsinsel,
 * Alexanderplatz).
 */
private val OF_STATION = Regex("^(building|railway|public_transport)=|^historic=heritage$|^amenity=(bus_station|taxi)$|^landuse=railway$")

/** Not what someone searching "IKEA" or a café's name means, unless they ask for it. */
private val BESIDE_PLACES = setOf(
    "amenity=bicycle_parking", "amenity=parking", "amenity=parking_entrance", "highway=bus_stop",
)

private val HBF = Regex("\\bHbf\\b\\.?", RegexOption.IGNORE_CASE)
private val BHF = Regex("\\b(Bhf|Bf)\\b\\.?", RegexOption.IGNORE_CASE)
private val CS = Regex("\\bCS\\b")
private val SPACES = Regex("\\s+")
private val WORD_HYPHEN = Regex("(\\p{L})[-\u2010](?=\\p{L})")
private val ABOUT_PARKING = Regex("park|halte|stop|bus", RegexOption.IGNORE_CASE)
private val STARTS_WITH_NUMBER = Regex("^-?\\d")

private val STATION_QUALIFIER = Regex(" (?:central|main)$", RegexOption.IGNORE_CASE)
private val RAIL_STATION = Regex("^(?:railway|rail|train) station,? (?:(?:in|near) )?|,? (?:railway|rail|train) station$", RegexOption.IGNORE_CASE)

/** "Varna railway station" or "train station in Varna" can be called just "Varna". */
private fun railStationName(query: String): String? {
    if (!query.contains("station", ignoreCase = true)) return null
    val text = query.trim().replace(SPACES, " ")
    return text.replaceFirst(RAIL_STATION, "").takeIf { it != text }
}

private fun railResults(
    query: String, name: String, filtered: List<Place>, results: List<Place>, global: List<Place>, hasWord: (Place) -> Boolean,
): List<Place> {
    val first = results.firstOrNull()
    fun key(s: String) = brandWords(s).joinToString(" ")
    fun called(p: Place, text: String) = key(p.name) == text || (p.localName ?: p.tags["name"])?.let(::key) == text
    val text = key(query)
    if (first != null && (hasWord(first) || called(first, text) || called(first, text.removeSuffix(" station")))) return results
    // Match the whole name even across punctuation ("Brussels-Central"). A prefix
    // would also accept "Värnamo" for "Varna".
    val typed = key(name)
    val town = typed.replace(STATION_QUALIFIER, "")
    // A station may outrank a city of the same name elsewhere ("Victoria").
    val city = filtered.firstOrNull { called(it, town) }?.takeIf { it.category == "place=city" }
    fun named(p: Place) = called(p, typed) || called(p, "$typed station") || p.otherNames.any { key(it) == typed }
    fun inTown(p: Place) = called(p, town) || (p.city != null && (key(p.city) == town ||
        (city != null && city.country == p.country && (p.city == city.name || p.city == city.city))))
    fun rail(p: Place) = p.category == "railway=station"
    fun building(p: Place) = p.category == "building=train_station"
    if (first != null && (rail(first) || building(first)) && (named(first) || inTown(first))) return results
    // A station named like the city can be in another country.
    fun sameCountry(p: Place) = city == null || p.country == city.country
    val stations = filtered.filter { rail(it) && sameCountry(it) }
    // The address can name the city in the UI language ("Nürnberg" for
    // "Nuremberg"). Use its bounds only as a fallback for ordinary results.
    val fallback = (if (city != null) results + global else results).filter {
        (building(it) || rail(it)) && sameCountry(it) &&
            (named(it) || inTown(it) || city?.bounds?.contains(it.lngLat) == true)
    }
    val found = stations.firstOrNull(::named) ?: stations.firstOrNull(::inTown) ?:
        fallback.firstOrNull(::building) ?: fallback.firstOrNull()
    if (found != null) return listOf(results.firstOrNull { it.id == found.id } ?: found) + results
    // When the city is known but its station isn't, don't let Enter choose a place
    // matching only "railway station".
    return if (city != null) results.filter(hasWord) else results
}

private val STATION_TYPE = Regex("air|airport|bus|coach|train|railway|charging|gas|petrol|filling|service|fire|police", RegexOption.IGNORE_CASE)

/** A name followed by "Station". Leave searches for a kind of station alone. */
private fun stationQuery(query: String): String? {
    val words = query.trim().split(SPACES)
    if (words.size < 2 || !words.last().equals("station", ignoreCase = true)) return null
    if (STATION_TYPE.matches(words[words.size - 2])) return null
    return words.dropLast(1).joinToString(" ")
}

private val STATION_SERVICES = setOf("amenity=atm", "amenity=telephone", "amenity=taxi", "amenity=bicycle_rental")
private fun stationShop(p: Place) = p.category?.startsWith("shop=") == true || servesFood(p.category)

/** Shops can have "Station" in their address when the station's name lacks it (web: missingStation). */
private fun missingStation(query: String, name: String, filtered: List<Place>, results: List<Place>): Place? {
    val first = results.firstOrNull() ?: return null
    fun called(p: Place, text: String) = normalize(p.name) == text || (p.localName ?: p.tags["name"])?.let(::normalize) == text
    fun matches(p: Place) = p.category in STATION && called(p, name)
    // A service may carry the station's name, or appear a second time as its address.
    val service = first.category in STATION_SERVICES || (first.category == "place=house" && first.address != null &&
        results.any { it.name == first.name && it.address == first.address && it.category in STATION_SERVICES })
    if (!service && (!stationShop(first) || called(first, query.replace(SPACES, " ")))) return null
    if (results.any(::matches)) return null
    return filtered.firstOrNull { matches(it) && distanceM(it.lngLat, first.lngLat) < 500 }
}

/**
 * How people write station names → how OSM names them: "Köln Hbf" is "Köln Hauptbahnhof",
 * "Utrecht CS" is "Utrecht Centraal". The geocoder doesn't know these abbreviations.
 */
fun expandAbbreviations(query: String): String = query
    .replace(HBF, "Hauptbahnhof")
    .replace(BHF, "Bahnhof")
    .replace(CS, "Centraal")

/** The map view: results within `radiusKm` of `center` count as near. */
data class SearchView(val center: LngLat, val radiusKm: Double)

/** Nearest stores of a chain among the suggestions (web: `BRAND_STORES`). */
private const val BRAND_STORES = 4

private val BRAND_PUNCTUATION = Regex("['’`´.]")
private val BRAND_SEPARATOR = Regex("[^\\p{L}\\p{N}]+")

/** Words of a brand or query as the geocoder keys them: "McDonald's" = "mcdonalds". */
fun brandWords(s: String): List<String> =
    normalize(s).replace(BRAND_PUNCTUATION, "").split(BRAND_SEPARATOR).filter { it.isNotEmpty() }

/** Places whose `brand` begins with the query's words: "aldi" → Aldi Süd and Aldi Nord. */
private fun matchesBrand(p: Place, words: List<String>): Boolean {
    val brand = p.tags["brand"] ?: return false
    return words.isNotEmpty() && brand.split(";").any { b ->
        val bw = brandWords(b)
        words.withIndex().all { (i, w) -> bw.getOrNull(i) == w }
    }
}

/** A chain the query names ("IKEA", "Aldi"): its name as its stores spell it, and the query. */
data class BrandMatch(val name: String, val query: String, val category: String? = null)

/**
 * The chain's name as its stores spell it: those branded with exactly the typed name if any
 * ("ok": OK, though OK express stations are nearer), else all of them ("aldi": Aldi Süd); the
 * more common spelling ("ALDI SÜD" and "Aldi Süd"), the nearest on a tie. Null without stores.
 */
fun brandMatch(query: String, stores: List<Place>): BrandMatch? {
    val first = stores.firstOrNull() ?: return null
    val typed = brandWords(query).joinToString(" ")
    fun nameOf(p: Place) = p.tags["brand"]?.split(";")?.first()?.trim()?.takeIf { it.isNotEmpty() } ?: p.name
    val exact = stores.filter { brandWords(nameOf(it)).joinToString(" ") == typed }
    val counts = exact.ifEmpty { stores }.groupingBy(::nameOf).eachCount()
    var name = nameOf(exact.firstOrNull() ?: first)
    for ((n, c) in counts) if (c > (counts[name] ?: 0)) name = n
    return BrandMatch(name, query.trim(), first.category)
}

/** Car parks and stops called after the store they serve ("IKEA Parkplatz", "Lidl"). */
private val BESIDE_VALUES = setOf("parking", "parking_entrance", "bicycle_parking", "car_sharing", "bus_station", "bus_stop")
/** Buildings, land use, towers, platforms: beside a store when named just like the chain. */
private val BESIDE_KEYS = setOf("building", "landuse", "man_made", "public_transport")

/**
 * What stands beside a chain's store and carries its name: its car park or bus stop, and the
 * building, land use or tower named just like the chain (the geocoder's `is_beside`, without
 * settlements: a hamlet called "Wolf" is a place of its own; and "BMW Headquarters" is a
 * building to go to, not one beside a BMW dealer). Web: `besideStore`.
 */
private fun besideStore(p: Place, chain: List<String>): Boolean {
    val key = p.category?.substringBefore('=') ?: ""
    val value = p.category?.substringAfter('=', "") ?: ""
    return value in BESIDE_VALUES || (key in BESIDE_KEYS && brandWords(p.name) == chain)
}

/** Stores beyond this many times the nearest one's distance (+ 30 km, at most + 100 km) aren't suggested. */
private const val STORE_SPREAD = 3.0

/**
 * A place called what was typed counts as around the map up to here, also beyond the view: in the
 * country the next doctor is 24 km away.
 */
private const val AROUND_KM = 100.0

/** An airport's terminals are at most this far from the middle of it, in metres. */
private const val TERMINAL_M = 5000.0
private val AIRFIELDS = setOf("aeroway=aerodrome", "aeroway=terminal")

/**
 * Villages, mountains, stations and sights: whoever types a word of their name often means one far
 * away ("eiffel"). Every town has the rest, like a cinema (the geocoder's `geographic`).
 */
private val GEOGRAPHIC = setOf(
    "place", "boundary", "natural", "water", "waterway", "mountain_pass", "railway", "aeroway", "tourism",
    "historic", "man_made",
)

/** A store this near (and in the view) leads whatever else is called so, at any zoom. */
private const val NEAR_STORE_KM = 15.0

/**
 * Whether a chain's nearest stores lead the suggestions (else they aren't shown, as without a
 * chain): when the nearest is in the view and within 15 km, or nothing in the view carries the
 * word but the chain's own places. "praxis" in Cologne: the doctors' practices, not Dutch DIY
 * stores 70 km away, however far the map is zoomed out; "ikea" in Riedlingen: the stores
 * (nothing there is called "IKEA"). Web: `chainLeads`.
 */
fun chainLeads(stores: List<Place>, local: List<Place>, query: String, view: SearchView): Boolean {
    val nearest = stores.firstOrNull() ?: return false
    fun inView(p: Place) = distanceM(p.lngLat, view.center) <= view.radiusKm * 1000
    if (distanceM(nearest.lngLat, view.center) <= minOf(view.radiusKm, NEAR_STORE_KM) * 1000) return true
    val words = brandWords(query)
    val keys = stores.map { brandWords(it.tags["brand"] ?: it.name) }.toSet()
    fun theirs(p: Place) = (p.tags["brand"] ?: "").split(";").any { brandWords(it) in keys }
    return local.none { p ->
        inView(p) && words.all { wholeWord(normalize(p.name), it) } && !theirs(p) && !besideStore(p, words)
    }
}

/**
 * The stores worth suggesting: not far beyond the nearest one ("quick" in Hamburg: the one 9 km
 * away, not the next at 114 and 419 km; IKEA's 46–107 km near Riedlingen all; ING's office in
 * Nürnberg 150 km from Munich, not those in Frankfurt and Luxembourg). Web: `nearStores`.
 */
fun nearStores(stores: List<Place>, center: LngLat): List<Place> {
    val first = stores.firstOrNull() ?: return emptyList()
    val d0 = distanceM(first.lngLat, center)
    val max = minOf(maxOf(STORE_SPREAD * d0, d0 + 30_000.0), d0 + 100_000)
    return stores.filter { distanceM(it.lngLat, center) <= max }
}

private val TOWNS = setOf("place=city", "place=town")
private val TOWN_PLACES = TOWNS + "place=village"

/**
 * People search for it by name from far away. (The node of a city whose municipality is called
 * otherwise is a "district" to Photon: Konya, in the province of that name.)
 */
private fun isMajor(p: Place) = p.kind in MAJOR_KINDS || p.category in TOWNS

/** Keep the municipality's card and outline, but route to the settlement: its node, else its own area (web: townCenters). */
private fun townCenters(places: List<Place>, candidates: List<Place> = places): List<Place> {
    val towns = candidates.filter { it.category in TOWN_PLACES }
    if (towns.isEmpty()) return places
    val centers = HashMap<String, Place>()
    for (p in places) {
        if (p.kind != "city" || p.category != "boundary=administrative" || p.country == null) continue
        val bounds = p.bounds ?: continue
        val inside = towns.filter {
            bounds.contains(it.lngLat) && it.country == p.country && it.name == p.name && it.city == null
        }
        val town = inside.filter { it.osmType == "node" }.ifEmpty { inside }.distinctBy { it.id }.singleOrNull() ?: continue
        val centered = p.copy(lngLat = town.lngLat)
        centers[p.id] = centered
        centers[town.id] = centered
    }
    return if (centers.isEmpty()) places else places.map { centers[it.id] ?: it }.distinctBy { it.id }
}

/** Without a map center or when the other requests were skipped, keep the geocoder's order. */
private fun singleAnswer(places: List<Place>) = townCenters(stationsForListings(places))

/**
 * Combines location-biased results (what's near the map view) with results of the same query
 * without bias. The bias is strong when zoomed in, so typing "Amsterdam" in Berlin would
 * otherwise only show "Amsterdamer Straße". Pure, unit-tested; the reasoning behind each rule
 * is in the web app's `mergeResults`, which this follows line by line.
 */
fun mergeResults(
    biased: List<Place>,
    global: List<Place>,
    query: String,
    limit: Int,
    view: SearchView? = null,
    /** The biased query with names in their own language (OSM `name`). */
    native: List<Place> = emptyList(),
    /** A lookup filtered to stations for a station name, otherwise to aerodromes. */
    filtered: List<Place> = emptyList(),
    /** The nearest stores of the chain the query names (the geocoder's `/brand`, nearest first). */
    brand: List<Place> = emptyList(),
    /**
     * The query is the word for a kind of place ("museum", "airport"), as the geocoder says: the
     * ones around are meant, not the best known one anywhere (the Louvre, Heathrow). Only a town of
     * exactly that name in the view leads; one in the same country is second, if the geocoder has it first.
     */
    kind: Boolean = false,
): List<Place> {
    val q = normalize(query.trim())
    // The local, global and native answers overlap. A translated name can differ even for the same id.
    val names = HashMap<String, String>()
    fun name(p: Place) = names.getOrPut(p.name) { normalize(p.name) }
    fun near(p: Place) = view == null || distanceM(p.lngLat, view.center) <= view.radiusKm * 1000
    fun around(p: Place) = near(p) || (view != null && distanceM(p.lngLat, view.center) <= AROUND_KM * 1000)
    // our country: that of the nearest place found
    val home = if (!kind || view == null) null
    else biased.filter { it.country != null && around(it) }.minByOrNull { distanceM(it.lngLat, view.center) }?.country
    // of a kind of place only a town of exactly that name in the view leads (Photon calls a village a
    // "city" too: with a pool in Piscina, that is what is meant)
    fun calledSo(p: Place) = p.category in TOWNS && name(p) == q
    fun mayLead(p: Place) = !kind || (calledSo(p) && near(p))
    // … and one the geocoder has first anywhere, in our country, is second: Çeşme in Turkey is a resort
    // and "fountain", Burg a town and "castle", but in France "stade" is no town in Germany
    fun outside(p: Place) = kind && calledSo(p) && !near(p)
    val town = global.firstOrNull()?.takeIf {
        outside(it) && (home == null || it.country == null || it.country == home)
    }
    // a county the geocoder has before a village of its name in it (a "city" to Photon): Doubs is the
    // département
    fun beforeItsVillage(p: Place): Boolean {
        val (w, s, e, n) = p.bbox?.takeIf { p.kind == "county" && name(p) == q } ?: return false
        return global.any { isMajor(it) && it.category == "place=village" && name(it) == q && it.lngLat.lon in w..e && it.lngLat.lat in s..n }
    }
    val lead = global.take(1).filter { (isMajor(it) || beforeItsVillage(it)) && mayLead(it) }
    // (typed with an accent it isn't the name without: "tüv" is no village called Tuv)
    fun accents(s: String) = normalize(s) != s.lowercase()
    val exact = global
        .filter { isMajor(it) && name(it) == q && mayLead(it) && (!accents(query.trim()) || accents(it.name)) }
        .take(2)
    val others = global
        .filter { it.kind in SETTLEMENT_KINDS && it !in exact && it !in lead }
        .take(1)
    fun isStreet(p: Place) = p.category?.startsWith("highway=") ?: false
    // every typed word as a whole word, in any order ("Munich airport" → "Munich
    // International Airport"), in the name as shown or in its own language
    val words = q.split(SPACES).filter { it.isNotEmpty() }
    val nativeName = native.associate { it.id to name(it) }
    // "Notre-Dame" can be written "Notre Dame". Only relax a full name, so a
    // hyphenated word can't match scattered parts of a longer airport name.
    fun spaced(s: String) = s.replace(WORD_HYPHEN, "$1 ")
    val fullName = spaced(q)
    fun allWords(n: String) = words.all { wholeWord(n, it) } || (fullName != q && spaced(n) == fullName)
    // … or the query is its abbreviation or official name ("KaDeWe"), one of up to 4 letters only in
    // capitals, as the geocoder ranks them ("tum" can be the start of a street's name)
    val abbreviation = q.length > 4 || query.none { it.isLowerCase() }
    fun hasWord(p: Place) = q.length >= 2 &&
        (allWords(name(p)) || nativeName[p.id]?.let(::allWords) == true ||
            (abbreviation && p.otherNames.any { normalize(it) == q }))
    fun wellKnown(p: Place) = p.tags["wikidata"] != null && !isStreet(p)
    // parts of a station (platforms, entrances, the railway "site") come after the station
    val aboutParking = ABOUT_PARKING.containsMatchIn(q)
    // a chain's name on what stands beside its stores (the IKEA tower, the bus stop, its car
    // park and land use): left out ("ikea parkplatz" is no chain and still finds the car park).
    // Everything else with the word stays, after the stores: "Wolf Apotheke", "Bäckerei Müller".
    val storeClasses = brand.map { it.category }.toSet()
    val chainWords = if (brand.isEmpty()) emptyList() else brandWords(q)
    fun notAStore(p: Place) =
        brand.isNotEmpty() && hasWord(p) && p.tags["brand"] == null && p.category !in storeClasses &&
            besideStore(p, chainWords)
    fun part(p: Place) =
        if (p.category in PART_OF_STATION || (!aboutParking && p.category in BESIDE_PLACES)) 1 else 0
    // A well-known place far away stays behind those around the map the geocoder ranked before it:
    // it knows how well known. "aok" near Riedlingen is the office there, not one 188 km away.
    val firstAround = biased.indexOfFirst { hasWord(it) && !isStreet(it) && around(it) }
    fun score(p: Place, i: Int) = when {
        !hasWord(p) -> 0
        wellKnown(p) && (firstAround < 0 || i < firstAround || around(p)) -> 3
        else -> 2
    }
    // (of a kind of place the geocoder's order stays: it knows which ones are of the kind, whatever
    // they are called: "Lukaskirche" before the bus stop "Kirche")
    val ranked = if (kind) biased else biased
        .mapIndexed { i, p -> Triple(p, i, score(p, i) - part(p) * 2) }
        .sortedWith(
            compareByDescending<Triple<Place, Int, Int>> { it.third }
                .thenBy { if (near(it.first)) 0 else 1 }
                .thenBy { it.second },
        )
        .map { it.first }
    fun free(p: Place?) = p != null && p !in lead && p !in exact
    // the geocoder's own best unbiased guess, when it is a well-known place: it matches every
    // language's name
    val top = global.firstOrNull()?.takeIf { wellKnown(it) && free(it) }
    val exactFar = global.firstOrNull { name(it) == q && wellKnown(it) && free(it) }
    val nearWord = biased.any { hasWord(it) && !isStreet(it) && near(it) }
    // "hno" in the country: the doctors around, not Hnojné in Slovakia, whose name only begins so.
    // With nothing around that is called so ("eiffelt"), it is the landmark being typed.
    // "kino" is the next one too, not "Kino International" in Berlin: if one around would lead instead.
    // (nativeHit: the well-known place named exactly so in its own language, as the UI names it if we can)
    val nativeHit = native.firstOrNull { name(it) == q && wellKnown(it) }
    val next = brand.firstOrNull() ?: ranked.firstOrNull()?.takeIf(::hasWord)
    val nextAround = next != null && !isStreet(next) && around(next)
    fun givesWay(p: Place) = nextAround && p.id != next.id && p.id != nativeHit?.id &&
        p.category?.substringBefore('=') !in GEOGRAPHIC
    fun localWord(p: Place) = nearWord || (firstAround >= 0 && q in name(p) && (!hasWord(p) || givesWay(p)))
    val shown = nativeHit?.let { hit -> (global + biased).firstOrNull { it.id == hit.id } }
    val nativeLandmark = (shown ?: nativeHit)?.takeIf { free(it) }
    val strong = nativeLandmark ?: top
    val landmark = when {
        // in the view anyway, or nothing near the view has that word: what the user means (of a kind of
        // place the geocoder knows whether it is: the Louvre, but not the best known bakery)
        strong != null && ((view != null && !kind && near(strong)) || (mayLead(strong) && !localWord(strong))) -> strong
        exactFar != null && !nearWord && mayLead(exactFar) -> exactFar
        else -> null
    }
    val fallback = if (landmark != null) null else nativeLandmark ?: exactFar
    // a chain: its nearest stores instead of the stores the text search found (a store with a
    // Wikidata entry is no landmark here)
    // the chain's other places stay: ING's cash machines near by, when its stores are its offices
    fun ofBrand(p: Place?) = p != null && brand.isNotEmpty() && p.category in storeClasses && matchesBrand(p, chainWords)
    val chain = if (brand.isNotEmpty()) brand.take(BRAND_STORES) + ranked.filterNot { ofBrand(it) || notAStore(it) } else ranked
    val first = landmark?.takeUnless(::ofBrand)
    val after = fallback?.takeUnless(::ofBrand)
    val merged = when {
        first != null -> listOf(first) + chain
        after != null -> chain + after
        else -> chain
    }
    // A city map's first landmark can differ in spelling or have its town in the query.
    fun keepsLead(here: Place, away: Place): Boolean {
        if (here.id == away.id || view == null || view.radiusKm > AROUND_KM || kind || brand.isNotEmpty()) return false
        if (here.tags["wikidata"].isNullOrEmpty() || part(here) != 0 || here.kind in SETTLEMENT_KINDS || !near(here) || near(away)) return false
        if (isStreet(here)) return name(here) == q && (global.isEmpty() || global.first().id == here.id)
        if (!away.tags["wikidata"].isNullOrEmpty() && hasWord(away)) return false
        val typed = brandWords(q)
        fun matches(title: String, city: String?): Boolean {
            val label = brandWords(title)
            return closeSpelling(typed, label) || (city != null && closeSpelling(typed, label + brandWords(city)))
        }
        val own = native.firstOrNull { it.id == here.id }
        return matches(here.name, here.city) || matches(own?.name ?: here.localName ?: here.name, own?.city ?: here.city)
    }
    val here = biased.firstOrNull()
    val local = if (here != null && merged.isNotEmpty() && keepsLead(here, merged.first())) listOf(here) + merged else merged
    // the station itself instead of its building or a single stop of the same name; a landmark
    // beside the station it named stays itself
    val candidates = global + biased + native
    val stations = candidates.filter { it.category in STATION }
    fun asStation(p: Place): Place =
        if (stations.isEmpty() || p.category in STATION || !OF_STATION.containsMatchIn(p.category ?: "")) p
        else stations.firstOrNull {
            name(it) == name(p) && distanceM(it.lngLat, p.lngLat) < STATION_M
        } ?: p
    val rail = railStationName(q)
    val stationName = if (rail != null || filtered.isEmpty()) null else stationQuery(q)
    val airports = if (rail != null || stationName != null) emptyList() else filtered
    // … and the airport itself instead of its terminal, if both are among the answers to "airport"
    val airfields = if (kind) (candidates + airports).filter { it.category == "aeroway=aerodrome" } else emptyList()
    fun asAirport(p: Place): Place =
        if (p.category != "aeroway=terminal") p
        else airfields.map { it to distanceM(it.lngLat, p.lngLat) }.filter { it.second < TERMINAL_M }.minByOrNull { it.second }?.first ?: p
    // dedupe by id and by what the user sees: OSM often has a city as node *and* boundary
    val seen = HashSet<String>()
    val out = ArrayList<Place>()
    // after a city of that name ("Frankfurt" is the city, then its airport), before the rest;
    // or first by its code ("FRA", "EDDF"): in capitals always; in small letters only where no
    // place or well-known name found starts with it ("eddf", "cgn" beside "CGN Pharma GmbH"),
    // not on the way to one ("ber" to Berlin, "bon" to Bonn, not Bonaire's airport)
    val code = queryAsAirportCode(query)
    val aName = code != null && query.trim() != code &&
        (biased + global + native).any { (it.kind in SETTLEMENT_KINDS || wellKnown(it)) && name(it).startsWith(q) }
    fun byCode(p: Place) =
        code != null && !aName && listOf(p.tags["iata"], p.tags["icao"]).any { it?.trim()?.uppercase() == code }
    // a 3–4 letter word of an airport's name only where a place is called just that ("Bonn",
    // "Hof"): "Bad" and "Den" are the start of many names, and of an airfield's
    // (of a kind of place only if the geocoder has none in the view: it knows the next one)
    val hasAirport = kind && biased.any { near(it) && it.category in AIRFIELDS }
    val airport = airports.firstOrNull {
        byCode(it) || (hasWord(it) && (q.length >= 5 || exact.isNotEmpty()) && (!kind || near(it) && !hasAirport))
    }
    // (Photon calls the IKEA land use in Bielefeld a "locality": no settlement for a chain)
    val settlements = others.filterNot(::notAStore)
    val order = buildList {
        addAll(lead)
        addAll(exact)
        addAll(local)
        addAll(settlements)
        if (airport != null) {
            // A distant airfield can share the words of a nearby landmark. Keep the landmark
            // first and still offer the airfield, unless the airport is well known or named in full.
            val best = local.firstOrNull()
            val index = when {
                byCode(airport) -> 0
                lead.isNotEmpty() || exact.isNotEmpty() -> lead.size + exact.size
                !wellKnown(airport) && !around(airport) && spaced(name(airport)) != fullName &&
                    best != null && wellKnown(best) && around(best) && hasWord(best) -> 1
                else -> 0
            }
            add(index, airport)
        }
    }
    // of a kind of place, whatever else is far away comes after all that is around
    fun tooFar(p: Place) = !mayLead(p) && !around(p)
    val (far, eligible) = stationsForListings(order, stations)
        .map { asAirport(asStation(it)) }.filter { it.id != town?.id }.partition(::tooFar)
    val close = if (rail != null && !kind && brand.isEmpty()) railResults(q, rail, filtered, eligible, global, ::hasWord) else eligible
    val station = if (stationName != null && !kind && brand.isEmpty()) missingStation(q, stationName, filtered, close) else null
    // (nor does one 40 km away lead, that the geocoder has first around the map, in whatever country)
    val head = station ?: close.firstOrNull { !outside(it) } ?: close.firstOrNull()
    for (p in listOfNotNull(head, town) + close + far) {
        val looks = "${name(p)}|${p.address ?: ""}"
        if (p.id in seen || looks in seen) continue
        seen += p.id
        seen += looks
        out += p
    }
    return addressFirst(townCenters(out, candidates), query, ::near).take(limit)
}

private val AIRPORT_CODE = Regex("^(?=.*[a-z])[a-z0-9]{3,4}$", RegexOption.IGNORE_CASE)

/**
 * The query as an airport code (IATA "FRA", ICAO "EDDF") in capitals, if it can be one: 3–4
 * letters and digits, a letter among them ("1012" is a postcode).
 */
fun queryAsAirportCode(query: String): String? = query.trim().takeIf { AIRPORT_CODE.matches(it) }?.uppercase()

private val HOUSE_NUMBER_LAST = Regex("^(.*\\D)\\s+(\\d+\\s?(?:[a-z]|bis|ter|quater)?)$", RegexOption.IGNORE_CASE)
private val HOUSE_NUMBER_FIRST = Regex("^\\d+\\s?(?:[a-z]|bis|ter|quater)?\\s+\\D", RegexOption.IGNORE_CASE)

/**
 * "Alexanderplatz 1", "Damrak 1, Amsterdam": someone typing a house number wants that
 * address, not the station or canal of the street's name. Results at exactly that address come
 * first (the address itself before shops in it), near before far. French ones are "1 Place
 * Bellecour", however they are typed; a name that only starts with a number ("3 Fonteinen") is
 * no address. The street can be typed by any of its names: "Viru 5" is shown as "Lehmstraße 5"
 * in German. A town typed after a comma goes before all of that ("Viru 5, Rakvere" with the map
 * on Tallinn).
 */
private fun addressFirst(places: List<Place>, query: String, near: (Place) -> Boolean): List<Place> {
    fun key(s: String) = normalize(s).replace(SPACES, "")
    val typed = query.substringBefore(",").trim()
    val m = HOUSE_NUMBER_LAST.find(typed)
    if (m == null && !HOUSE_NUMBER_FIRST.containsMatchIn(typed)) return places
    val targets = listOfNotNull(key(typed), m?.let { key(it.groupValues[2] + it.groupValues[1]) })
    fun named(p: Place) = m != null && key(p.name) in targets
    fun byStreetName(p: Place): Boolean {
        val n = p.addr?.housenumber ?: return false
        return p.streetNames.any { key(it + n) in targets || key(n + it) in targets }
    }
    fun at(p: Place) = named(p) || key((p.address ?: "").substringBefore(",")) in targets || byStreetName(p)
    val town = key(query.substringAfter(",", ""))
    fun inTown(p: Place) = p.addr?.city?.let { it.isNotBlank() && key(it) in town } == true
    fun rank(p: Place) =
        (if (p.category == "place=house" || named(p)) 0 else 1) + (if (near(p)) 0 else 2) + (if (inTown(p)) 0 else 4)
    val hits = places.filter(::at).sortedBy(::rank)
    return if (hits.isEmpty()) places else hits + places.filterNot(::at)
}

/** How long the far and native-name queries may hold up suggestions. */
private const val OPTIONAL_DEADLINE_MS = 1200L

/** Partial suggestions are useful now, but the next search should retry the missing matches. */
class Found(
    val places: List<Place>,
    val fromPhone: Boolean = false,
    val brand: BrandMatch? = null,
    val complete: Boolean = true,
    /** A nearby query filled its limit before deduplication and name filtering. */
    val nearbyLimitReached: Boolean = false,
    /** The geocoder's `kind_word`. */
    val kind: Boolean = false,
)

/** Most `osm_tag` values one nearby question takes (geocoder server.rs / OfflineGeocoder `MAX_LIST`). */
const val MAX_OSM_TAGS = 16

class Geocoder(
    private val http: Http,
    /**
     * The phone answers the next search itself (`SearchHttp`). Its local query covers
     * all regions and languages. Only a station name or airport code needs a second lookup.
     */
    private val phoneAnswers: () -> Boolean = { false },
    /**
     * The server alone, for the queries that only add to the main one (far, native-name,
     * filtered): one that fails must not send search to the phone, nor wait for it there.
     */
    private val serverOnly: Http = http,
    /** "near Paulus Potterstraat" in the UI language (`AppStrings.nearStreet`). */
    private val nearStreet: (String) -> String = { "near $it" },
    /** UI language (two letters); results and country names come in it when the index has it. */
    private val language: () -> String,
) {
    private val lang: String get() = language().takeIf { it in SEARCH_LANGUAGES } ?: "default"

    private fun HttpResponse.checkedData(): PhotonResponse {
        checkShare()
        if (!ok) throw ApiException("search failed: HTTP $status")
        return try {
            searchData()
        } catch (e: IllegalArgumentException) {
            throw ApiException("search: unreadable answer", e)
        }
    }

    private fun PhotonResponse.places(): List<Place> {
        val language = language()
        return features.mapNotNull { placeFromPhoton(it, language, nearStreet) }
    }

    private suspend fun search(params: List<Pair<String, String>>, path: String = "/api/search/api", via: Http = http): Found {
        val res = via.get(path, params)
        val data = res.checkedData()
        return Found(data.places(), res.local, kind = data.kind_word == true)
    }

    /**
     * Suggestions for what was typed, biased towards `near` (the map centre) at `zoom`. Without
     * `near`, the geocoder's own order.
     */
    suspend fun searchPlaces(query: String, near: LngLat? = null, zoom: Double = 12.0, limit: Int = 8): List<Place> =
        find(query, near, zoom, limit).places

    private fun bias(near: LngLat, zoom: Double) = listOf(
        "lon" to "%.5f".format(Locale.ROOT, near.lon),
        "lat" to "%.5f".format(Locale.ROOT, near.lat),
        "zoom" to min(16.0, max(4.0, zoom + 2)).roundToInt().toString(),
        "location_bias_scale" to "0.3",
    )

    /** One request while typing. Never trigger an offline fallback or mark the server down. */
    internal suspend fun preview(key: SuggestionKey): List<Place> {
        val q = expandAbbreviations(key.text)
        val base = listOf("q" to q, "limit" to key.limit.toString(), "lang" to lang)
        val near = key.center ?: return singleAnswer(search(base, via = serverOnly).places)
        val local = search(base + bias(near, key.zoom), via = serverOnly)
        return mergeResults(local.places, emptyList(), q, key.limit, searchView(near, key.zoom), kind = local.kind)
    }

    // About half the width of the view: what the user is looking at.
    private fun searchView(near: LngLat, zoom: Double) = SearchView(near, max(10.0, 40_000 / 2.0.pow(zoom)))

    /**
     * `searchPlaces`, saying whether the phone answered; with `brands` also the chain the query
     * names ("IKEA": its nearest stores among the suggestions, and `Found.brand`).
     */
    suspend fun find(
        query: String,
        near: LngLat? = null,
        zoom: Double = 12.0,
        limit: Int = 8,
        brands: Boolean = false,
    ): Found {
        val q = expandAbbreviations(query)
        val base = listOf("q" to q, "limit" to limit.toString(), "lang" to lang)
        if (near == null) {
            val result = search(base)
            return Found(singleAnswer(result.places), result.fromPhone)
        }
        // Strong location bias when zoomed in, weak when looking at the whole country; two
        // levels tighter than the view (see the web app).
        val bias = bias(near, zoom)
        val view = searchView(near, zoom)
        val rail = railStationName(q)
        val station = rail?.replace(STATION_QUALIFIER, "") ?: stationQuery(q)
        val filteredQuery = if (station != null) {
            // Match an English rail query against English and local names even in another UI language.
            buildList {
                add("q" to station)
                add("limit" to "5")
                add("lang" to if (rail != null) "en" else lang)
                add("osm_tag" to "railway:station")
                if (rail != null) add("osm_tag" to "place:city")
            }
        } else {
            listOf("q" to q, "limit" to "1", "lang" to lang, "osm_tag" to "aeroway:aerodrome")
        }
        // The phone searches every region and language in one go.
        suspend fun phoneMode(local: Found): Found {
            // An explicit rail search can miss the station even when no tenant matched.
            val findStation = station != null && phoneAnswers() &&
                (rail != null || local.places.any { stationShop(it) || it.category in STATION_SERVICES })
            val filtered = if (!findStation && queryAsAirportCode(query) == null) emptyList() else try {
                search(filteredQuery).takeIf { it.fromPhone }?.places.orEmpty()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                emptyList()
            }
            val places = mergeResults(local.places, emptyList(), q, limit, view, filtered = filtered, kind = local.kind)
            return Found(places, fromPhone = true)
        }
        if (phoneAnswers()) {
            val local = search(base + bias)
            // If the server answered after all, we skipped its other queries.
            return if (local.fromPhone) phoneMode(local) else Found(singleAnswer(local.places), complete = false)
        }
        // A successful empty answer is different from a missing one (null).
        suspend fun optional(fetch: suspend () -> List<Place>?): List<Place>? =
            withTimeoutOrNull(OPTIONAL_DEADLINE_MS) {
                try {
                    fetch()
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
            }
        suspend fun bestEffort(params: List<Pair<String, String>>) = optional {
            search(params, via = serverOnly).takeUnless { it.fromPhone }?.places
        }
        // far and native-name matches need a few letters to mean anything
        val wide = query.trim().length >= 3
        return coroutineScope {
            val local = async { search(base + bias) }
            val global = async {
                // at this zoom the position only says which country we look at, to ~10 km (see the web app)
                val country = listOf(
                    "lon" to "%.1f".format(Locale.ROOT, near.lon),
                    "lat" to "%.1f".format(Locale.ROOT, near.lat),
                    "zoom" to "4",
                )
                if (wide) bestEffort(listOf("q" to q, "limit" to "5", "lang" to lang) + country) else emptyList()
            }
            val native = async {
                if (wide) bestEffort(listOf("q" to q, "limit" to limit.toString(), "lang" to "default") + bias)
                else emptyList()
            }
            // One filtered lookup: the named station, else an airport by name or code.
            val filtered = async {
                if (query.trim().length >= 5 || queryAsAirportCode(query) != null) {
                    bestEffort(filteredQuery)
                } else {
                    emptyList()
                }
            }
            // a chain's nearest stores: an empty answer for anything that isn't one (two letters
            // already name one: "dm")
            val stores = async {
                if (brands && query.trim().length >= 2) {
                    optional { brandStores(q, near, BRAND_STORES) }
                } else {
                    emptyList()
                }
            }
            val mine = local.await()
            // The phone took over. The remaining server answers no longer apply.
            if (mine.fromPhone) {
                global.cancel()
                native.cancel()
                filtered.cancel()
                stores.cancel()
                return@coroutineScope phoneMode(mine)
            }
            var complete = true
            fun List<Place>?.matches() = this ?: emptyList<Place>().also { complete = false }
            val all = global.await().matches()
            // no chain when a city of that name is what the search found first ("Essen" the city,
            // whatever a chain is called): its stores would push the city's other places out
            val city = all.firstOrNull()
            val cityNamed = city != null && isMajor(city) && normalize(city.name) == normalize(q.trim())
            val found = if (cityNamed) emptyList<Place>().also { stores.cancel() } else stores.await().matches()
            val chain = if (chainLeads(found, mine.places, q, view)) nearStores(found, near) else emptyList()
            val places = mergeResults(
                mine.places, all, q, limit, view,
                native.await().matches(), filtered.await().matches(), chain, mine.kind,
            )
            Found(places, brand = brandMatch(q, chain), complete = complete)
        }
    }

    /**
     * The nearest stores of the chain `query` names, nearest first (the geocoder's `/brand`,
     * one per site). Empty when it names no chain, or the server doesn't know `/brand` (Photon).
     */
    suspend fun brandStores(query: String, near: LngLat?, limit: Int = 10): List<Place> {
        val params = listOf("q" to query, "limit" to limit.toString(), "lang" to lang) +
            (near?.let {
                listOf("lon" to "%.5f".format(Locale.ROOT, it.lon), "lat" to "%.5f".format(Locale.ROOT, it.lat))
            } ?: emptyList())
        val res = serverOnly.get("/api/search/brand", params)
        if (res.status == 404) return emptyList()
        res.checkShare()
        if (!res.ok) throw ApiException("brand search failed: HTTP ${res.status}")
        val data = try {
            lenientJson.decodeFromString<PhotonResponse>(res.body)
        } catch (e: IllegalArgumentException) {
            throw ApiException("brand search: unreadable answer", e)
        }
        val language = language()
        return data.features.mapNotNull { placeFromPhoton(it, language) }
    }

    /** The address or place at a point (a long press on the map); null if nothing is near. */
    suspend fun reverse(lngLat: LngLat): Place? {
        val res = http.get(
            "/api/search/reverse",
            listOf(
                "lon" to "%.6f".format(Locale.ROOT, lngLat.lon),
                "lat" to "%.6f".format(Locale.ROOT, lngLat.lat),
                "limit" to "1",
                "lang" to lang,
                "radius" to "0.3",
            ),
        )
        if (!res.ok) return null
        val language = language()
        return runCatching { res.searchData() }.getOrNull()
            ?.features?.firstOrNull()?.let { placeFromPhoton(it, language, nearStreet) }
    }

    /**
     * Places of given OSM tags (e.g. "amenity:restaurant") around a point, nearest first, with
     * their OSM details (opening hours, cuisine, …).
     */
    suspend fun nearby(
        center: LngLat,
        osmTags: List<String>,
        radiusKm: Double = 5.0,
        limit: Int = 30,
        carChargersOnly: Boolean = false,
    ): List<Place> {
        if (!carChargersOnly) return findNearby(center, osmTags, radiusKm, limit).places
        // Ask for 50 before applying the car host's (often six-row) limit.
        return findNearby(center, osmTags, radiusKm, limit = 50).places.filter { isCarCharger(it.tags) }.take(limit)
    }

    /**
     * `nearby`, saying whether the phone answered. More tags than one question takes (things to
     * do, restaurants, cafés and hotels together): several questions, nearest of all first
     * (web: photon.ts `nearbyPlaces`).
     */
    suspend fun findNearby(
        center: LngLat,
        osmTags: List<String>,
        radiusKm: Double = 5.0,
        limit: Int = 30,
        /** Filters on extra tags (`osm_extra`, our geocoder's addition): "cuisine:pizza". */
        extra: List<String> = emptyList(),
    ): Found = nearbyStep(center, osmTags, radiusKm, limit, extra, emptyList(), limit).first

    /** A single tag request may try wider radii until there are enough raw hits. Only a
     * server reporting a requested radius can skip steps in this list (web: `nearbyStep`). */
    internal suspend fun nearbyStep(
        center: LngLat, osmTags: List<String>, radiusKm: Double, limit: Int, extra: List<String>,
        furtherKm: List<Double>, minimum: Int,
    ): Pair<Found, Double?> {
        val chunks = osmTags.distinct().chunked(MAX_OSM_TAGS).ifEmpty { listOf(emptyList()) }
        val base = listOf(
            "lon" to "%.6f".format(Locale.ROOT, center.lon),
            "lat" to "%.6f".format(Locale.ROOT, center.lat),
            "radius" to radiusKm.toString(),
            "limit" to limit.toString(),
            "lang" to lang,
        )
        // Split requests have to be merged at the same radius before counting.
        val widen = chunks.size == 1 && osmTags.isNotEmpty() && furtherKm.isNotEmpty() && !phoneAnswers()
        suspend fun ask(tags: List<String>): Pair<Found, Double?> {
            val params = base + tags.map { "osm_tag" to it } + extra.map { "osm_extra" to it }
            val path = "/api/search/reverse"
            if (!widen) return search(params, path) to null
            val res = http.get(path, params + listOf("radius_steps" to furtherKm.joinToString(","), "min_results" to minimum.toString()))
            // Photon rejects unknown parameters. An older OpenWebMap server just ignores them.
            if (res.status == 400) return search(params, path) to null
            val data = res.checkedData()
            val km = (data.radius_km as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull
            return Found(data.places(), res.local) to km?.takeIf { !res.local && (it == radiusKm || it in furtherKm) }
        }
        // Most categories fit in one request. Only launch parallel jobs for the others.
        val answers = if (chunks.size == 1) listOf(ask(chunks.first())) else coroutineScope {
            chunks.map { tags -> async { ask(tags) } }.awaitAll()
        }
        // one place once (the index has an object under each of its tags; two questions may both
        // find it; a list's rows are keyed by it): the first kept, knowing its other tags (a
        // museum's chip finds the attraction), as the web app
        val byId = LinkedHashMap<String, Place>()
        for ((answer, _) in answers) for (p in answer.places) {
            val kept = byId[p.id]
            if (kept == null) byId[p.id] = p
            else if (p.category != null && p.category != kept.category && p.category !in kept.otherCategories) byId[p.id] = kept.copy(otherCategories = kept.otherCategories + p.category)
        }
        val unique = byId.values.toList()
        val places = if (answers.size == 1) unique else unique.sortedBy { distanceM(center, it.lngLat) }.take(limit)
        val found = Found(
            places.filter(::hasName),
            answers.any { it.first.fromPhone },
            nearbyLimitReached = unique.size >= limit || answers.any { it.first.places.size >= limit },
        )
        return found to answers.first().second
    }

    /** Not only a number. (A place without a name is called by its address, "12 Rue Haute".) */
    private fun hasName(p: Place) = p.name.isNotEmpty() &&
        (!STARTS_WITH_NUMBER.containsMatchIn(p.name) ||
            (!p.addr?.street.isNullOrEmpty() && p.name == tidyName(streetLine(p.country, p.addr.street, p.addr.housenumber))))

    internal class PlacesAlong(val places: List<Place>, val total: Int, val complete: Boolean)

    /**
     * Places within `withinM` of an encoded line (5 decimals), spread over all of it, and how many
     * there are (the geocoder's `/along`). Null when the server doesn't know `/along` (an older
     * one, or Photon) or gives no answer: the phone may still have its own places nearby.
     */
    internal suspend fun placesAlong(line: String, withinM: Double, query: AlongQuery, limit: Int): PlacesAlong? {
        if (phoneAnswers()) return null
        val params = listOf("line" to line, "within" to withinM.roundToInt().toString(), "limit" to limit.toString(), "lang" to lang) +
            query.osmTags.map { "osm_tag" to it } + query.extra.map { "osm_extra" to it } + listOfNotNull(query.name?.let { "q" to it })
        val res = try {
            serverOnly.get("/api/search/along", params)
        } catch (_: ApiException) {
            return null
        }
        if (res.status == 404 || res.status >= 500) return null
        val data = res.checkedData()
        // (what somebody typed may begin with a number: "7-Eleven")
        return PlacesAlong(data.places().filter { query.name != null || hasName(it) }, data.total ?: 0, data.complete ?: false)
    }

    /**
     * The shops, cafés and services inside a venue (a mall, a station, a museum …): "At this
     * place" on the card (web: place/inside.ts `placesInside`). Null: no venue found, or a
     * geocoder without /inside (the Photon fallback, an older server).
     */
    suspend fun inside(place: Place): Inside? {
        if (!isVenue(place)) return null
        val category = place.category ?: return null
        val type = place.osmType?.firstOrNull()?.uppercaseChar() ?: return null
        val res = http.get(
            "/api/search/inside",
            listOf(
                "lon" to "%.6f".format(Locale.ROOT, place.lngLat.lon),
                "lat" to "%.6f".format(Locale.ROOT, place.lngLat.lat),
                "osm" to "$type${place.osmId}",
                "osm_key" to category.substringBefore('='),
                "osm_value" to category.substringAfter('=', ""),
                "limit" to MAX_INSIDE.toString(),
                "lang" to lang,
            ),
        )
        if (!res.ok) return null
        val data = runCatching { lenientJson.decodeFromString<InsideResponse>(res.body) }.getOrNull() ?: return null
        val venue = data.venue ?: return null
        val b = venue.bbox.takeIf { it.size == 4 } ?: return null
        val language = language()
        val places = data.features.mapNotNull { placeFromPhoton(it, language) }.filter { it.name.isNotEmpty() }
        return if (places.isEmpty()) null else Inside(BBox(b[0], b[1], b[2], b[3]), places)
    }

    /**
     * Places of given OSM tags with a word in their name ("Pizzeria Roma" for pizza), near a
     * point: a search's cuisine finds places without a cuisine tag too (web: `namedNearby`).
     */
    suspend fun namedNearby(center: LngLat, word: String, osmTags: List<String>): Found {
        val params = listOf(
            "q" to word,
            "limit" to "50",
            "lang" to lang,
            "lon" to "%.5f".format(Locale.ROOT, center.lon),
            "lat" to "%.5f".format(Locale.ROOT, center.lat),
            "zoom" to "16",
            "location_bias_scale" to "1",
        ) + osmTags.map { "osm_tag" to it }
        return search(params)
    }

    /**
     * The full entry (address, opening hours, website …) of a place known only by name,
     * position and OSM id, e.g. a POI tapped on the map: the same OSM object near there.
     */
    suspend fun lookup(place: Place): Place? {
        val type = place.osmType ?: return null
        val id = place.osmId ?: return null
        return placesNamed(place.name, place.lngLat).firstOrNull { it.osmType == type && it.osmId == id }
    }

    /** What the index has under a name near a point: one request, for a place whose name is known. */
    suspend fun placesNamed(name: String, near: LngLat): List<Place> = search(
        listOf(
            "q" to name,
            "limit" to "15",
            "lang" to lang,
            "lon" to "%.5f".format(Locale.ROOT, near.lon),
            "lat" to "%.5f".format(Locale.ROOT, near.lat),
            "zoom" to "16",
            "location_bias_scale" to "0.1",
        ),
    ).places
}
