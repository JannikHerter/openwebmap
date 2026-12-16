package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.countryAt
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Place
import java.util.Locale

/*
 * Fuel prices from our places service (`/v1/fuel`): a station's own prices (DE: MTS-K, once
 * we are an approved consumer information service) and the official maximum prices of Belgium
 * and Luxembourg. A port of the web app's fuel/fuel.ts and the types of packages/shared
 * ("FuelStation", "FuelMaxPrices", "FuelComplaint").
 */

/** e10, e5, diesel, super98, lpg → €/l including VAT, as published (3 decimals). */
typealias FuelPrices = Map<String, Double>

@Serializable
data class FuelStation(
    /** "mtsk:<the station's MTS-K UUID>". */
    val id: String,
    val name: String = "",
    val brand: String? = null,
    val address: String? = null,
    val lngLat: List<Double>,
    val prices: FuelPrices = emptyMap(),
    /** When the station last changed a price (ISO). */
    val updated: String? = null,
    /** mtsk: live data; example: the development fixture, never real prices. */
    val source: String = "mtsk",
) {
    val at: LngLat get() = LngLat(lngLat.getOrElse(0) { 0.0 }, lngLat.getOrElse(1) { 0.0 })
}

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
data class FuelResponse(val stations: List<FuelStation> = emptyList(), val max: List<FuelMaxPrices> = emptyList())

/** The fuels a driver picks between, in the order the web app's chips show them. */
val FUEL_KINDS = listOf("e10", "e5", "diesel", "super98", "lpg")

/** Names on the pumps (the same in all four languages). */
val FUEL_LABELS = mapOf("e10" to "Super E10", "e5" to "Super E5", "super98" to "Super Plus 98", "diesel" to "Diesel", "lpg" to "LPG")

/** Who publishes the maximum prices, named as their licences ask (web: FuelInfo.tsx `MAX_SOURCES`). */
val FUEL_MAX_SOURCES = mapOf("statbel" to "FPS Economy / Statbel (CC BY 4.0)", "statec" to "STATEC (CC0)")

/** The name § 7 MTSKraftV asks us to mark the German stations' prices with. */
const val MTSK_SOURCE = "Markttransparenzstelle für Kraftstoffe (MTS-K)"

fun isFuelStation(place: Place) = place.category == "amenity=fuel" || place.id.startsWith("mtsk:")

/** 1.789 → "1.789 €" / "1,789 €" (pump prices have three decimals). */
fun formatFuelPrice(price: Double, locale: Locale): String = String.format(locale, "%.3f €", price)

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
            recent.firstOrNull { now - it.at < REUSE_MS && it.box.west <= box.west && it.box.south <= box.south && it.box.east >= box.east && it.box.north >= box.north }
        }
        if (hit != null) return hit.res.copy(stations = hit.res.stations.filter { box.contains(it.at) })
        val bbox = listOf(box.west, box.south, box.east, box.north).joinToString(",") { String.format(Locale.ROOT, "%.5f", it) }
        val res = try {
            http.getFromServer("/api/places/v1/fuel", listOf("bbox" to bbox), cache.server)
        } catch (_: ApiException) {
            return null
        }
        if (!res.ok || cache !== areas.current()) return null
        val answer = runCatching { lenientJson.decodeFromString<FuelResponse>(res.body) }.getOrNull() ?: return null
        synchronized(recent) {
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

private fun simple(s: String?) = (s ?: "").lowercase().replace(Regex("[^a-z0-9]+"), "")

/** OSM's "Aral" or brand=Aral and MTS-K's "ARAL". */
private fun sameBrand(place: Place, station: FuelStation): Boolean {
    val brand = simple(station.brand)
    if (brand.length < 2) return false
    return listOf(place.tags["brand"], place.name).any { n ->
        val s = simple(n)
        s.length >= 2 && (s == brand || s.startsWith(brand) || brand.startsWith(s))
    }
}

/**
 * Feed stations for a list of OSM stations, each to at most one: within `nearM`, or within
 * `brandM` under the same brand (MTS-K places a station by its address, OSM by its forecourt).
 * Closest pairs first, a brand match counting as closer.
 */
fun assignStations(places: List<Place>, stations: List<FuelStation>, nearM: Double = 60.0, brandM: Double = 150.0): Map<String, FuelStation> {
    data class Pair(val place: String, val station: FuelStation, val score: Double)
    val pairs = ArrayList<Pair>()
    for (place in places) {
        for (station in stations) {
            val d = distanceM(place.lngLat, station.at)
            val brand = sameBrand(place, station)
            if (d > if (brand) brandM else nearM) continue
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

/** A feed station the search index doesn't know, as a place for the list. */
fun placeFromStation(station: FuelStation) = Place(
    id = station.id,
    name = station.name,
    lngLat = station.at,
    address = station.address,
    category = "amenity=fuel",
    // the feed is the German MTS-K: its stations are in Germany, even next to a border
    country = "de",
    tags = station.brand?.let { mapOf("brand" to it) } ?: emptyMap(),
)

/**
 * The official maximum prices where the place is (BE, LU), if any. The search index's country
 * comes first: our outlines are 1–3 km off, and border towns (Martelange, Rodange, Aachen) are
 * where most stations of a fuel-tourism strip stand.
 */
fun maxPricesAt(place: Place, max: List<FuelMaxPrices>): FuelMaxPrices? {
    val country = place.country ?: countryAt(place.lngLat)
    return max.firstOrNull { it.country == country }
}

/** The fuel a list shows: E10 when anything has it, else the first that something has. */
fun listFuelKind(prices: List<FuelPrices>): String? = FUEL_KINDS.firstOrNull { k -> prices.any { k in it } }
