package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.zoneAt
import java.time.Instant
import java.time.ZoneId

/*
 * Live free spaces of car parks from our places service (`/v1/parking`).
 * A port of the web app's parking/parking.ts and the types of packages/shared ("ParkingSite").
 */

@Serializable
data class ParkingSite(
    val id: String,
    val name: String = "",
    val lngLat: List<Double>,
    /** Spaces in total and free right now (free null = no live count). */
    val capacity: Int? = null,
    val free: Int? = null,
    /** Closed now, or reported full. */
    val open: Boolean? = null,
    val full: Boolean? = null,
    /** When the operator last counted (ISO). */
    val updated: String? = null,
    /** The operator's page. */
    val url: String? = null,
    /** mobidata-bw, rdw, gent, vdl or city. */
    val source: String = "rdw",
    /** Who published it, where the licence asks to name them ("Stadt Freiburg"). */
    val publisher: String? = null,
    /** Ordinary spaces reserved for this network's riders. */
    val standardSpacesFor: String? = null,
) {
    val at: LngLat get() = LngLat(lngLat.getOrElse(0) { 0.0 }, lngLat.getOrElse(1) { 0.0 })
}

@Serializable
private data class ParkingResponse(val sites: List<ParkingSite> = emptyList())

/** The platforms the counts come through, as their licences ask to name them. */
val PARKING_SOURCES = mapOf(
    "mobidata-bw" to "via MobiData BW (DL-DE-BY-2.0, CC BY 4.0, CC0)",
    "rdw" to "RDW (CC0)",
    "gent" to "Mobiliteitsbedrijf Gent (Modellicentie Gratis Hergebruik)",
    "vdl" to "data.public.lu",
    "city" to "OpenWebMap",
)

/** Answers of the last minute are reused (counts change every few minutes). */
private const val REUSE_MS = 60_000L

/**
 * How full a car park usually is per hour of the week, learnt by the places service from the
 * operator's live counts, not from visitors (`/v1/parking/typical`; packages/shared
 * "ParkingTypical"). [week]: weekday (0 = Monday) × hour, percent taken, null where unknown.
 */
typealias ParkingTypical = WeeklyOccupancy

/** Hourly means in the source's units (percent for parking, sensor counts for other venues). */
@Serializable
data class WeeklyOccupancy(val id: String, val week: List<List<Int?>> = emptyList(), val since: String = "")

/** The typical values are learnt over weeks: asked again after an hour (as the service's cache header). */
private const val TYPICAL_MS = 3_600_000L

class ParkingApi(private val http: Http, private val nowMs: () -> Long = System::currentTimeMillis) {
    private class Recent(val box: BBox, val at: Long, val sites: List<ParkingSite>, val cachedOnly: Boolean)

    private val areas = ServerCache(http) { ArrayList<Recent>() }
    private val occupancy = ServerCache(http) { HashMap<String, Pair<Long, ParkingTypical?>>() }

    /** How full a car park usually is (web: parking.ts `fetchTypical`); null while it isn't known. */
    suspend fun typical(id: String): ParkingTypical? {
        val now = nowMs()
        val cache = occupancy.current()
        val typicals = cache.values
        synchronized(typicals) { typicals[id]?.takeIf { now - it.first < TYPICAL_MS } }?.let { return it.second }
        val res = try {
            http.getFromServer("/api/places/v1/parking/typical", listOf("id" to id), cache.server)
        } catch (_: ApiException) {
            return null
        }
        // 404: not counted on enough days yet; remembered as well, for the hour. Other errors
        // (a 502 while the service restarts) are asked again next time.
        if (cache !== occupancy.current() || (!res.ok && res.status != 404)) return null
        val typical = if (res.ok) runCatching { lenientJson.decodeFromString<ParkingTypical>(res.body) }.getOrNull()?.takeIf { it.week.size == 7 } else null
        synchronized(typicals) { typicals[id] = now to typical }
        return typical
    }

    /** The car parks with live counts in a box; none when the service has no answer. */
    suspend fun inBox(box: BBox, cachedOnly: Boolean = false): List<ParkingSite> = inBoxOrNull(box, cachedOnly).orEmpty()

    /** On the card a failed check (null) keeps the last count. An empty answer withdraws it. */
    suspend fun inBoxOrNull(box: BBox, cachedOnly: Boolean = false): List<ParkingSite>? {
        // the list's area answers the availability of its car parks and a card opened from it
        val boxes = box.feedBoxes()
        val stored = cachedOnly || boxes.size > 1
        val now = nowMs()
        val cache = areas.current()
        val recent = cache.values
        val hit = synchronized(recent) {
            recent.firstOrNull { now - it.at < REUSE_MS && it.box.contains(box) && it.cachedOnly == stored }
        }
        if (hit != null) return hit.sites.filter { box.contains(it.at) }
        val replies = http.feedReplies<ParkingResponse>("/api/places/v1/parking", boxes, cache.server,
            parameter = if (stored) "cachedBbox" else "bbox", extra = listOf("riders" to "1"))
        if (replies.isEmpty() || cache !== areas.current()) return null
        val sites = replies.singleOrNull()?.sites ?: replies.flatMap { it.sites }.distinctBy { it.id }
        if (replies.size == boxes.size) synchronized(recent) {
            recent.add(0, Recent(box, now, sites, stored))
            while (recent.size > 4) recent.removeAt(recent.lastIndex)
        }
        return sites
    }
}

private val P_NUMBER = Regex("\\bP\\s?(\\d{1,2})\\b", RegexOption.IGNORE_CASE)

/** "P2" in "Hoog Catharijne P2", "Parkhaus P 5": the number operators sign car parks by. */
private fun pNumber(name: String?) = name?.let { P_NUMBER.find(it)?.groupValues?.get(1) }

/** "Schwabentor" and "Schwabentor (P16)", or two names with the same P-number. */
fun sameCarPark(a: String?, b: String?): Boolean {
    val pa = pNumber(a)
    val pb = pNumber(b)
    if (pa != null && pb != null) return pa == pb
    fun bare(s: String?) = (s ?: "").replace(Regex("\\(?\\bP\\s?\\d{1,2}\\b\\)?", RegexOption.IGNORE_CASE), "")
        .lowercase().replace(Regex("[^\\p{L}\\p{N}]+"), " ").trim()
    val x = bare(a)
    return x.length >= 3 && x == bare(b)
}

private val CITY_PREFIX = Regex("""^(?:parking|parkhaus|parcheggio|parkiraliste|(?:javna )?garaza|p\+r|liityntapysakointi|p-)\s+""")
private fun cityName(name: String) = normalize(name).replace(CITY_PREFIX, "")

/** In Luxembourg, distinct garages can be 45 m apart but two entrances can be 185 m apart. */
fun matchesParkingSite(name: String?, site: ParkingSite, d: Double): Boolean =
    if (site.source == "city") d < 200 && name != null && sameCarPark(cityName(name), cityName(site.name))
    else if (site.source == "vdl") d < 20 || (d < 200 && sameCarPark(name?.replace(Regex("^parking\\s+", RegexOption.IGNORE_CASE), ""), site.name))
    else d < 120 || (d < 300 && sameCarPark(name, site.name))

/** An OSM car park (or any place) to give a feed site to. */
data class ParkSpot(val id: String, val name: String?, val at: LngLat)

/**
 * Feed sites for a list of OSM car parks, each site to at most one car park, normally within 120 m
 * (RDW locates a facility by its entrance, OSM by the car park's middle). Pairs with the same
 * P-number first, then the closest pairs: in a cluster (Hoog Catharijne's P2–P5 within 100 m)
 * nearest-per-car-park gave one garage its neighbour's count.
 */
fun assignSites(parks: List<ParkSpot>, sites: List<ParkingSite>): Map<String, ParkingSite> {
    data class Pair(val park: String, val site: ParkingSite, val score: Double)
    val pairs = ArrayList<Pair>()
    for (park in parks) {
        for (site in sites) {
            if (park.id == site.id && site.source == "city") {
                pairs += Pair(park.id, site, -2000.0)
                continue
            }
            if ((park.id.startsWith("vdl:") || park.id.startsWith("city:")) && park.id != site.id) continue
            val d = distanceM(site.at, park.at)
            if (site.source == "vdl" || site.source == "city") {
                if (!matchesParkingSite(park.name, site, d)) continue
            } else if (d > 120) continue
            val p = pNumber(park.name)
            val q = pNumber(site.name)
            // a different P-number is another car park, whatever the distance
            if (p != null && q != null && p != q) continue
            pairs += Pair(park.id, site, d - if (p != null && p == q) 1000 else 0)
        }
    }
    pairs.sortBy { it.score }
    val out = LinkedHashMap<String, ParkingSite>()
    val used = HashSet<String>()
    for ((park, site) in pairs) {
        if (park in out || site.id in used) continue
        out[park] = site
        used += site.id
    }
    return out
}

/** Free spaces (and of how many), or null when the site has no live count; full is full, whatever it counts. */
data class FreeSpaces(val free: Int, val total: Int? = null)

fun freeLabel(site: ParkingSite): FreeSpaces? {
    val free = site.free ?: return null
    return FreeSpaces(if (site.full == true) 0 else free, site.capacity?.takeIf { it > 0 })
}


/** Weekday (0 = Monday) and hour (0–23) on the clocks of a zone (web: shared `weekHour`). */
data class WeekHour(val day: Int, val hour: Int)

fun weekHour(ms: Long, zone: ZoneId): WeekHour {
    val t = Instant.ofEpochMilli(ms).atZone(zone)
    return WeekHour(t.dayOfWeek.value - 1, t.hour)
}

/** The live count's share of spaces taken, in percent (web: `percentTaken`). */
fun percentTaken(site: ParkingSite): Int? {
    val capacity = site.capacity?.takeIf { it > 0 } ?: return null
    if (site.open == false) return null
    if (site.full == true) return 100
    val free = site.free ?: return null
    return Math.round((1 - free.toDouble() / capacity).coerceIn(0.0, 1.0) * 100).toInt()
}

enum class Usual { FULLER, EMPTIER, USUAL }

data class NowVsUsual(val now: Int, val usual: Int, val verdict: Usual)

/** Percentage points a live count must differ by to be "fuller/emptier than usual". */
private const val UNUSUAL_POINTS = 15

/** Right now against the usual for this hour (web: `nowVsUsual`); null without both. */
fun nowVsUsual(site: ParkingSite, typical: ParkingTypical, nowMs: Long): NowVsUsual? {
    val live = percentTaken(site) ?: return null
    val (day, hour) = weekHour(nowMs, zoneAt(site.at))
    val usual = typical.week.getOrNull(day)?.getOrNull(hour) ?: return null
    val diff = live - usual
    val verdict = when {
        diff >= UNUSUAL_POINTS -> Usual.FULLER
        diff <= -UNUSUAL_POINTS -> Usual.EMPTIER
        else -> Usual.USUAL
    }
    return NowVsUsual(live, usual, verdict)
}

/** The hours with a typical value on any day: one axis for every day (web: `hourRange`). */
fun hourRange(typical: WeeklyOccupancy): IntRange? {
    var first = 24
    var last = -1
    for (day in typical.week) {
        day.forEachIndexed { h, v ->
            if (v != null) {
                first = minOf(first, h)
                last = maxOf(last, h)
            }
        }
    }
    return if (last < 0) null else first..last
}
