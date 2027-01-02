package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.model.ChargerFilter
import org.openwebmap.app.core.model.EvPlug
import org.openwebmap.app.core.model.FAST_CHARGING_KW
import org.openwebmap.app.core.model.Place
import java.time.Instant
import java.util.Locale
import kotlin.math.cos
import kotlin.math.max

/*
 * Live charging locations from our places service (`/v1/charging`): the NL, LU, German
 * (MobiData BW) and Swiss (BFE) feeds with live availability, and the German register. A port of the web app's charging/charging.ts
 * and the types of packages/shared ("ChargeLocation").
 */

@Serializable
data class ChargeConnectors(
    /** type2, ccs, chademo, type1, other. */
    val plug: String = "other",
    val powerKw: Double = 0.0,
    val dc: Boolean = false,
    val total: Int = 0,
    /** Live: connectors free right now (null = no live data). */
    val available: Int? = null,
    /** Price for charging without a contract ("ad hoc", AFIR), if the operator publishes it. */
    val price: ChargePrice? = null,
)

/**
 * An ad-hoc price, VAT included. Only the parts that always apply (no blocking fees, no
 * time-of-day prices). `kWhMax`: the highest of several energy prices.
 */
@Serializable
data class ChargePrice(
    val currency: String = "EUR",
    val kWh: Double? = null,
    val kWhMax: Double? = null,
    val minute: Double? = null,
    val session: Double? = null,
)

/**
 * An ad-hoc price as one line: "€0.79/kWh", "€0.47–€0.57/kWh + €0.10/min", `perSession`
 * writes "€1.00 per session". A port of the web app's formatChargePrice.
 */
fun formatChargePrice(price: ChargePrice, locale: Locale, perSession: (String) -> String): String {
    val fmt = java.text.NumberFormat.getCurrencyInstance(locale)
    runCatching { fmt.currency = java.util.Currency.getInstance(price.currency) }
    val parts = buildList {
        price.kWh?.let { kWh ->
            add(price.kWhMax?.let { "${fmt.format(kWh)}–${fmt.format(it)}/kWh" } ?: "${fmt.format(kWh)}/kWh")
        }
        price.minute?.let { add("${fmt.format(it)}/min") }
        price.session?.let { add(perSession(fmt.format(it))) }
    }
    return parts.joinToString(" + ")
}

@Serializable
data class ChargeLocation(
    val id: String,
    val lngLat: List<Double>,
    val name: String? = null,
    val operator: String? = null,
    val address: String? = null,
    val connectors: List<ChargeConnectors> = emptyList(),
    /** When the operator last reported (ISO). */
    val updated: String? = null,
    /**
     * ndw, chargy: live availability; ocpdb: German operators' live AFIR feeds via MobiData BW;
     * bnetza: the German register (no live state); bfe: Switzerland's charge points with their
     * live state (Swiss Federal Office of Energy); ecomovement and indigo: Belgian charge points
     * (no live state).
     */
    val source: String = "bnetza",
    /** Who published it, with the licence ("EnBW AG (CC BY 4.0)"). */
    val publisher: String? = null,
) {
    val at: LngLat get() = LngLat(lngLat.getOrElse(0) { 0.0 }, lngLat.getOrElse(1) { 0.0 })
}

@Serializable
data class ChargingResponse(
    val locations: List<ChargeLocation> = emptyList(),
    /** Per source: when we last fetched it successfully (ISO). */
    val fetched: Map<String, String> = emptyMap(),
    /** One half of a wide lookup failed. Missing rows may still have recent counts. */
    @kotlinx.serialization.Transient val partial: Boolean = false,
)

/** Answers of the last minute are reused (live counts change every few minutes). */
private const val REUSE_MS = 60_000L

class ChargingApi(private val http: Http, private val nowMs: () -> Long = System::currentTimeMillis) {
    private class Recent(val box: BBox, val minKw: Double, val at: Long, val res: ChargingResponse)

    private val areas = ServerCache(http) { ArrayList<Recent>() }

    private suspend fun fetch(path: String, query: List<Pair<String, String>>, server: String? = null): ChargingResponse {
        val res = if (server == null) http.get(path, query) else http.getFromServer(path, query, server)
        // an error isn't "no chargers here": callers decide what to say
        if (!res.ok) throw ApiException("charging: HTTP ${res.status}")
        return runCatching { lenientJson.decodeFromString<ChargingResponse>(res.body) }.getOrNull()
            ?: throw ApiException("charging: no answer")
    }

    /** Live charging locations in a box, only those with a connector at least `minKw` fast. */
    suspend fun inBox(box: BBox, minKw: Double = 0.0): ChargingResponse {
        // the list's area answers its stations' availability and a card opened from it
        val now = nowMs()
        val cache = areas.current()
        val recent = cache.values
        val hit = synchronized(recent) {
            recent.firstOrNull {
                it.minKw <= minKw && now - it.at < REUSE_MS && it.box.contains(box)
            }
        }
        if (hit != null) {
            return hit.res.copy(locations = hit.res.locations.filter { l ->
                box.contains(l.at) && (minKw <= 0 || l.connectors.any { it.powerKw >= minKw })
            })
        }
        val boxes = box.feedBoxes()
        val replies = http.feedReplies<ChargingResponse>("/api/places/v1/charging", boxes, cache.server, extra = buildList {
            // At the 500-site limit the nearest to the search centre must win on both sides.
            if (boxes.size > 1) add("near" to String.format(Locale.ROOT, "%.5f,%.5f", (box.west + box.east) / 2, (box.south + box.north) / 2))
            if (minKw > 0) add("minKw" to number(minKw))
            add("sources" to CHARGING_SOURCE_IDS.joinToString(","))
        })
        if (cache !== areas.current()) throw ApiException("charging: server changed")
        if (replies.isEmpty()) throw ApiException("charging: no answer")
        if (replies.size < boxes.size) return replies.first().copy(partial = true)
        val res = replies.singleOrNull() ?: ChargingResponse(
            replies.flatMap { it.locations }.distinctBy { it.source to it.id },
            replies.first().fetched + replies.last().fetched,
        )
        // The service caps each reply at 500. A full half may have left some out.
        if (replies.all { it.locations.size < 500 }) {
            synchronized(recent) {
                recent.add(0, Recent(box, minKw, now, res))
                while (recent.size > 4) recent.removeAt(recent.lastIndex)
            }
        }
        return res
    }

    /** Chargers within `withinM` of a stretch of route (at most ~300 km), nearest to it first. */
    suspend fun along(line: List<LngLat>, minKw: Double = 0.0, withinM: Double = 2000.0, server: String? = null): ChargingResponse =
        fetch("/api/places/v1/charging/along", buildList {
            add("line" to encodePolyline(line, 5))
            add("within" to number(withinM))
            if (minKw > 0) add("minKw" to number(minKw))
            add("sources" to CHARGING_SOURCE_IDS.joinToString(","))
        }, server)
}

/**
 * The publishers this build credits (ui/LiveInfo.kt `CHARGING_SOURCES`; web: charging.ts
 * `CREDITED`): the service sends only theirs, so a publisher added later never shows up
 * without its credit line.
 */
val CHARGING_SOURCE_IDS = listOf(
    "ndw", "chargy", "ocpdb", "bnetza", "bfe", "ecomovement", "irve", "fintraffic", "vialietuva", "tii", "yme",
    "hamburg", "belib", "letel", "greenmobility", "evolt", "chargyuk", "indigo",
)

private fun number(v: Double) = if (v == Math.floor(v)) v.toLong().toString() else v.toString()

private val SOCKET_TAG = mapOf("type2" to "socket:type2", "ccs" to "socket:type2_combo", "chademo" to "socket:chademo", "type1" to "socket:type1")

// A city report can expire while the card is open. Keep the saved national site's id.
private fun ChargeLocation.placeId(): String {
    val inventory = when (source) {
        "hamburg" -> "bnetza"
        "belib" -> "irve"
        else -> source
    }
    return "charging:$inventory:$id"
}

/** The feed a list row was made from (`placeFromLocation`'s id), for the list's credit line (web: charging.ts `feedSourceOf`). */
fun feedSourceOf(placeId: String): String? = Regex("^charging:([a-z]+):").find(placeId)?.groupValues?.get(1)

/**
 * A feed location as a place for the charging list: many stations in the NL/LU feeds have no
 * name in OSM and so aren't in the search index. Plugs and power become OSM-style tags, so the
 * plug filters work for them too.
 */
fun placeFromLocation(loc: ChargeLocation, fallbackName: String): Place {
    val tags = LinkedHashMap<String, String>()
    for (c in loc.connectors) {
        val key = SOCKET_TAG[c.plug] ?: continue
        tags[key] = ((tags[key]?.toIntOrNull() ?: 0) + c.total).toString()
        val output = "$key:output"
        val kw = max(c.powerKw, tags[output]?.substringBefore(' ')?.toDoubleOrNull() ?: 0.0)
        tags[output] = "${number(kw)} kW"
    }
    loc.operator?.let { tags["operator"] = it }
    return Place(
        id = loc.placeId(),
        name = loc.name?.takeIf { it.isNotEmpty() } ?: loc.operator?.takeIf { it.isNotEmpty() } ?: fallbackName,
        lngLat = loc.at,
        category = "amenity=charging_station",
        tags = tags,
        address = loc.address,
    )
}

private fun simple(s: String) = s.lowercase().replace(Regex("[^a-z0-9]+"), "")

/** Whether an OSM name ("TotalEnergies Laadpunt") names this feed location's operator. */
fun namesOperator(name: String?, loc: ChargeLocation): Boolean {
    val n = simple(name.orEmpty())
    if (n.length < 3) return false
    return listOf(loc.operator, loc.name).any { o ->
        val k = simple(o.orEmpty())
        k.length >= 3 && (n.contains(k) || k.contains(n))
    }
}

/**
 * The feed location a station's card shows: a row from the feed is that location (another
 * hub can have one at the same spot), an OSM station the nearest one.
 */
fun locationFor(locations: List<ChargeLocation>, place: Place): ChargeLocation? =
    locations.firstOrNull { place.id == it.placeId() } ?: nearbyCharger(locations, place)

/** For a list of stations. A city and its national register can share an id: keep the feed order. */
fun chargerLookup(locations: List<ChargeLocation>): (Place) -> ChargeLocation? {
    val byId = HashMap<String, ChargeLocation>()
    for (location in locations) byId.putIfAbsent(location.placeId(), location)
    return { place -> byId[place.id] ?: nearbyCharger(locations, place) }
}

private fun nearbyCharger(locations: List<ChargeLocation>, place: Place) =
    nearestLocation(locations, place.lngLat, name = place.name)

/**
 * The feed location for an OSM charging station: the nearest one within `maxM`, or up to
 * `sameNameM` when the OSM name names its operator (feeds and OSM often place a site at
 * different ends of a car park).
 */
fun nearestLocation(locations: List<ChargeLocation>, at: LngLat, maxM: Double = 60.0, name: String? = null, sameNameM: Double = 200.0): ChargeLocation? {
    var best: ChargeLocation? = null
    var bestD = Double.POSITIVE_INFINITY
    for (l in locations) {
        val d = distanceM(at, l.at)
        if (d >= bestD || d > maxOf(maxM, sameNameM)) continue
        val limit = if (namesOperator(name, l)) sameNameM else maxM
        if (d <= limit) {
            best = l
            bestD = d
        }
    }
    return best
}

data class Availability(val free: Int, val total: Int)

/** Show a count only if every matching group reports availability. */
fun availability(loc: ChargeLocation, filters: Set<ChargerFilter> = emptySet()): Availability? {
    val fast = ChargerFilter.FAST in filters
    val anyPlug = filters.none { it != ChargerFilter.FAST }
    var free = 0
    var total = 0
    for (c in loc.connectors) {
        if (!anyPlug && EvPlug.entries.none { it.id == c.plug && it.filter in filters }) continue
        // As in the list filters, a DC plug counts as fast when power is unknown.
        if (fast) {
            val isFast = if (c.powerKw > 0) c.powerKw >= FAST_CHARGING_KW else c.plug == "ccs" || c.plug == "chademo"
            if (!isFast) continue
        }
        free += c.available ?: return null
        total += c.total
    }
    return if (total > 0) Availability(free, total) else null
}

/** A status this old (a station that stopped reporting) is no "free" in a list. */
private const val STALE_MS = 24 * 3_600_000L

/** Whether the operator reported the status recently (or the feed has no times at all). */
fun freshStatus(loc: ChargeLocation, nowMs: Long = System.currentTimeMillis()): Boolean {
    val t = loc.updated?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: return true
    return nowMs - t <= STALE_MS
}

/** Box of ±`m` metres around a point. */
fun boxAround(at: LngLat, m: Double): BBox {
    val dLat = m / 111_320
    val dLon = m / (111_320 * cos(Math.toRadians(at.lat)))
    return BBox(at.lon - dLon, at.lat - dLat, at.lon + dLon, at.lat + dLat)
}
