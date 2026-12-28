package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.countryAt
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.kindLabel
import java.text.Normalizer
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

/*
 * Fuel prices from our places service (`/v1/fuel`): a station's own prices and the
 * official maximum prices of Belgium and Luxembourg. A port of the web app's fuel/fuel.ts and
 * the types of packages/shared ("FuelStation", "FuelSource", "FuelMaxPrices", "FuelComplaint").
 */

/** Per litre in the station’s currency. Caps are in euros. */
typealias FuelPrices = Map<String, Double>

@Serializable
data class FuelStation(
    /** "mtsk:<the station's MTS-K UUID>", "fuel:<feed>:<the publisher's number>". */
    val id: String,
    /** Empty where the feed names no stations (France). */
    val name: String = "",
    val brand: String? = null,
    val address: String? = null,
    val lngLat: List<Double>,
    val prices: FuelPrices = emptyMap(),
    /** ISO code in lower case; missing for MTS-K's, all of them German. */
    val country: String? = null,
    /** When the station last changed a price (ISO; the open feeds': its own clock with the offset). */
    val updated: String? = null,
    /** The prices reported earlier than `updated`, each with its time. */
    val times: Map<String, String> = emptyMap(),
    /** Fuels only sold with service, at this price (Italy); the others are self-service. */
    val served: List<String> = emptyList(),
    /** mtsk: live data; example: the development fixture, never real prices; else see `sources`. */
    val source: String = "mtsk",
    val currency: String = "EUR",
) {
    val at: LngLat get() = LngLat(lngLat.getOrElse(0) { 0.0 }, lngLat.getOrElse(1) { 0.0 })
}

/**
 * Who publishes a country's station prices. It comes with the answer, so a further country
 * needs no update of the app.
 */
@Serializable
data class FuelSource(
    /** The publisher, with the licence's name if there is one. */
    val name: String,
    val url: String = "",
    /** What the pumps there call the fuels ("Gazole"). */
    val names: Map<String, String> = emptyMap(),
    /** What they call a price with service ("servito"). */
    val served: String? = null,
    val snapshot: Boolean = false,
)

@Serializable
data class FuelMaxPrices(
    /** be or lu. */
    val country: String,
    val prices: FuelPrices = emptyMap(),
    /** The day the newest of these prices applies from (YYYY-MM-DD). */
    val validFrom: String = "",
    /** statbel or statec. */
    val source: String = "",
)

@Serializable
data class FuelResponse(
    val stations: List<FuelStation> = emptyList(),
    val max: List<FuelMaxPrices> = emptyList(),
    /** The publishers of `stations`, by `source`; none for MTS-K's. */
    val sources: Map<String, FuelSource> = emptyMap(),
)

/** The fuels a driver picks between, in the order the web app's chips show them. */
val FUEL_KINDS = listOf("e10", "e5", "petrol", "diesel", "super98", "lpg", "e85")

/** Names on the pumps in Germany and the Benelux; the open feeds bring their countries' own. */
val FUEL_LABELS = mapOf(
    "petrol" to "95", "e10" to "Super E10", "e5" to "Super E5", "super98" to "Super Plus 98", "diesel" to "Diesel", "lpg" to "LPG", "e85" to "E85",
)

/** "Gazole", "Benzina (servito)": a fuel as the pumps of a station's country name it. */
fun fuelLabel(kind: String, station: FuelStation? = null, source: FuelSource? = null): String {
    val name = source?.names?.get(kind) ?: FUEL_LABELS[kind] ?: kind
    return if (source?.served != null && station != null && kind in station.served) "$name (${source.served})" else name
}

/** When the station reported a price, on its own clock: "18 Dec, 10:08" (web: `reportedAt`). */
fun reportedAt(station: FuelStation, kind: String, locale: Locale): String? {
    // "2026-12-18T10:08+01:00": the clock is there to read, whatever zone the phone is in
    val time = station.times[kind] ?: station.updated ?: return null
    val day = if (locale.language == "de") "d. MMM" else "d MMM"
    return runCatching { LocalDateTime.parse(time.take(16)).format(DateTimeFormatter.ofPattern("$day, HH:mm", locale)) }.getOrNull()
}

/** Who publishes the maximum prices, named as their licences ask (web: FuelInfo.tsx `MAX_SOURCES`). */
val FUEL_MAX_SOURCES = mapOf("statbel" to "FPS Economy / Statbel (CC BY 4.0)", "statec" to "STATEC (CC0)")

/** The name § 7 MTSKraftV asks us to mark the German stations' prices with. */
const val MTSK_SOURCE = "Markttransparenzstelle für Kraftstoffe (MTS-K)"

/** A station only the feeds know: its place carries the feed's id. */
fun isFeedStation(id: String) = id.startsWith("mtsk:") || id.startsWith("fuel:")

fun isFuelStation(place: Place) = place.category == "amenity=fuel" || isFeedStation(place.id)

/** Prices travel in major currency units. UK pumps display pence per litre. */
fun formatFuelPrice(price: Double, locale: Locale, currency: String = "EUR"): String = when (currency) {
    "GBP" -> String.format(locale, "%.1fp", price * 100)
    "EUR" -> String.format(locale, "%.3f €", price)
    else -> String.format(locale, "%.2f %s", price, currency)
}

/** "1,749" or "1.749" → 1.749; null for anything that isn't a pump price (web: `parsePumpPrice`). */
fun parsePumpPrice(value: String): Double? {
    val n = value.trim().replace(',', '.').toDoubleOrNull() ?: return null
    return n.takeIf { it in 0.2..5.0 }
}

/** What a "wrong data" report says, in MTS-K's complaint types (packages/shared `FuelComplaintType`). */
val FUEL_PRICE_COMPLAINTS = listOf("e10" to "wrongPriceE10", "e5" to "wrongPriceE5", "diesel" to "wrongPriceDiesel")
val FUEL_TEXT_COMPLAINTS = listOf(
    "wrongPetrolStationName", "wrongPetrolStationBrand", "wrongPetrolStationStreet",
    "wrongPetrolStationHouseNumber", "wrongPetrolStationPostcode", "wrongPetrolStationPlace",
)

enum class ComplaintResult { SENT, TOO_MANY, FAILED }

/** Answers of the last minute are reused (stations change their prices every few minutes at most). */
private const val REUSE_MS = 60_000L

class FuelApi(private val http: Http, private val nowMs: () -> Long = System::currentTimeMillis) {
    private class Recent(val box: BBox, val at: Long, val res: FuelResponse)

    private val areas = ServerCache(http) { ArrayList<Recent>() }

    /**
     * The stations with prices in a box and every country's caps; null when the service has no
     * answer (a card then keeps what it showed: web fetchFuel throws).
     */
    suspend fun inBox(box: BBox): FuelResponse? {
        // the list's area answers a card opened from it
        val now = nowMs()
        val cache = areas.current()
        val recent = cache.values
        val hit = synchronized(recent) {
            recent.firstOrNull { now - it.at < REUSE_MS && it.box.contains(box) }
        }
        if (hit != null) return hit.res.copy(stations = hit.res.stations.filter { box.contains(it.at) })
        val boxes = box.feedBoxes()
        // credits=1: we name the publishers in the answer's `sources` (without it only MTS-K's stations come)
        val replies = http.feedReplies<FuelResponse>("/api/places/v1/fuel", boxes, cache.server, extra = listOf("credits" to "1", "currencies" to "1"))
        if (replies.isEmpty() || cache !== areas.current()) return null
        // Each reply carries every country's price caps.
        val answer = replies.singleOrNull() ?: replies.last().copy(
            stations = replies.flatMap { it.stations }.distinctBy { it.id },
            sources = replies.fold(emptyMap()) { all, reply -> all + reply.sources },
        )
        if (replies.size == boxes.size) synchronized(recent) {
            recent.add(0, Recent(box, now, answer))
            while (recent.size > 4) recent.removeAt(recent.lastIndex)
        }
        return answer
    }

    /** "Wrong data" at a station: `price` for a wrong price, `text` (the right value) for the others. */
    suspend fun complain(station: String, type: String, price: Double? = null, text: String? = null): ComplaintResult {
        val body = buildJsonObject {
            put("station", JsonPrimitive(station))
            put("type", JsonPrimitive(type))
            price?.let { put("price", JsonPrimitive(it)) }
            text?.let { put("text", JsonPrimitive(it)) }
        }.toString()
        val res = try {
            http.postJson("/api/places/v1/fuel/complaints", body)
        } catch (_: ApiException) {
            return ComplaintResult.FAILED
        }
        return when {
            res.ok -> ComplaintResult.SENT
            res.status == 429 -> ComplaintResult.TOO_MANY
            else -> ComplaintResult.FAILED
        }
    }
}

private fun simple(s: String?) = Normalizer.normalize(s.orEmpty(), Normalizer.Form.NFD).lowercase().replace(Regex("[^a-z0-9]+"), "")

// Older feeds often use a former name (e.g. CEPSA for Moeve in Spain).
private val checkBrands = setOf("gb", "is", "ro", "cy")

/** OSM's "Aral" or brand=Aral and MTS-K's "ARAL". */
private fun sameBrand(place: Place, station: FuelStation, strict: Boolean): Boolean {
    val brand = simple(station.brand)
    if (brand.length < 2) return false
    val tag = place.tags["brand"]
    val names = if (strict && !tag.isNullOrEmpty()) tag.split(";") else listOf(tag, place.name)
    return names.any { n ->
        val s = simple(n)
        s.length >= 2 && (s == brand || s.startsWith(brand) || brand.startsWith(s))
    }
}

/**
 * Feed stations for a list of OSM stations, each to at most one: within `nearM`, or within
 * `brandM` under the same brand (MTS-K places a station by its address, OSM by its forecourt).
 * Closest pairs first, a brand match counting as closer. A feed that names neither station nor
 * brand (France) gets 100 m: docs/data-sources/fuel.md#matching.
 */
fun assignStations(places: List<Place>, stations: List<FuelStation>, nearM: Double = 60.0, brandM: Double = 150.0): Map<String, FuelStation> {
    data class Pair(val place: String, val station: FuelStation, val score: Double)
    val pairs = ArrayList<Pair>()
    for (place in places) {
        for (station in stations) {
            if (place.country != null && place.country != (station.country ?: "de")) continue
            val d = distanceM(place.lngLat, station.at)
            if (d > maxOf(brandM, nearM, 100.0)) continue
            val strict = station.country in checkBrands
            val brand = sameBrand(place, station, strict)
            if (strict && !brand && !place.tags["brand"].isNullOrEmpty() && !station.brand.isNullOrEmpty()) continue
            if (d > if (brand) brandM else if (station.name.isEmpty()) 100.0 else nearM) continue
            pairs += Pair(place.id, station, d - if (brand) 1000 else 0)
        }
    }
    pairs.sortBy { it.score }
    val out = LinkedHashMap<String, FuelStation>()
    val taken = HashSet<String>()
    for ((place, station) in pairs) {
        if (place in out || station.id in taken) continue
        out[place] = station
        taken += station.id
    }
    return out
}

/** A feed station the search index doesn't know, as a place for the list (`language`: for one without a name). */
fun placeFromStation(station: FuelStation, language: String) = Place(
    id = station.id,
    name = station.name.ifEmpty { kindLabel("amenity=fuel", language) ?: "" },
    lngLat = station.at,
    address = station.address,
    category = "amenity=fuel",
    // the German MTS-K names no country: its stations are in Germany, even next to a border
    country = station.country ?: "de",
    tags = station.brand?.let { mapOf("brand" to it) } ?: emptyMap(),
)

/**
 * The official maximum prices where the place is (BE, LU), if any. The search index's country
 * comes first: most stations of a fuel-tourism strip stand right at a border (Martelange,
 * Rodange).
 */
fun maxPricesAt(place: Place, max: List<FuelMaxPrices>): FuelMaxPrices? {
    val country = place.country ?: countryAt(place.lngLat)
    return max.firstOrNull { it.country == country }
}

/** The fuel a list shows: E10 when anything has it, else the first that something has. */
fun listFuelKind(prices: List<FuelPrices>): String? = FUEL_KINDS.firstOrNull { k -> prices.any { k in it } }
