package org.openwebmap.app.core.trip

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import java.util.Locale

/*
 * Planning a bike or walking trip by the numbers of a node network (fietsknooppunten,
 * wandelknooppunten, Knotenpunkte): "12 45 7" → the junctions with those numbers, each the one
 * nearest to the junction before. Numbers repeat across a country, so the first one is the one
 * nearest to where the trip starts. A port of the web app's trip/junctions.ts.
 */

/** "cycling" or "hiking" (the server's /tiles/junctions-<network>.json). */
data class Junction(val at: LngLat, val ref: String)

/** At most this many junctions in one trip (a long day's ride). */
const val MAX_JUNCTIONS = 40

/** The first junction: within this of the start. */
private const val FIRST_MAX_M = 30_000.0

/** Junctions of a network are a few km apart; one further away is another place's. */
private const val HOP_MAX_M = 15_000.0

private fun normalizeRef(ref: String) = ref.replace(Regex("^0+(?=.)"), "").uppercase(Locale.ROOT)

/** "12 - 45, 7 > 033" → ["12", "45", "7", "33"] (signposts and maps write "05" or "5"). */
fun parseJunctionNumbers(text: String): List<String> =
    text.split(Regex("[\\s,;>→–-]+"))
        .map { it.trim() }
        .filter { Regex("^[0-9A-Za-z]{1,4}$").matches(it) }
        .map(::normalizeRef)
        .take(MAX_JUNCTIONS + 1)

sealed interface JunctionsResolved {
    data class Found(val points: List<LngLat>) : JunctionsResolved

    /** `after`: the number before it (none: the first wasn't near the start). */
    data class Missing(val missing: String, val after: String? = null) : JunctionsResolved
}

/** Each number's junction, nearest to the one before (the first nearest to `near`). */
fun resolveJunctions(junctions: List<Junction>, numbers: List<String>, near: LngLat): JunctionsResolved {
    val byRef = junctions.groupBy({ normalizeRef(it.ref) }, { it.at })
    val points = ArrayList<LngLat>()
    var from = near
    numbers.forEachIndexed { i, n ->
        val max = if (i == 0) FIRST_MAX_M else HOP_MAX_M
        var best: Pair<LngLat, Double>? = null
        for (p in byRef[n].orEmpty()) {
            val d = distanceM(from, p)
            // not the junction we are at (a number repeated by mistake)
            if (i > 0 && d < 1) continue
            if (d <= max && (best == null || d < best.second)) best = p to d
        }
        val found = best ?: return JunctionsResolved.Missing(n, numbers.getOrNull(i - 1))
        points += found.first
        from = found.first
    }
    return JunctionsResolved.Found(points)
}

/** `[[lon, lat, "ref"], …]` of the server's file; empty for anything else. */
fun parseJunctions(text: String): List<Junction> = runCatching {
    (Json.parseToJsonElement(text) as JsonArray).mapNotNull { e ->
        val a = e as? JsonArray ?: return@mapNotNull null
        val lon = (a.getOrNull(0) as? JsonPrimitive)?.doubleOrNull ?: return@mapNotNull null
        val lat = (a.getOrNull(1) as? JsonPrimitive)?.doubleOrNull ?: return@mapNotNull null
        val ref = (a.getOrNull(2) as? JsonPrimitive)?.content ?: return@mapNotNull null
        Junction(LngLat(lon, lat), ref)
    }
}.getOrDefault(emptyList())

/** The region's junctions of one network, loaded the first time they are needed (300–500 kB compressed). */
class JunctionNetworks(private val http: Http, private val serverOf: () -> String) {
    private val lock = Mutex()
    private var loadedFrom: String? = null
    private val loaded = HashMap<String, List<Junction>>()

    /** Throws ApiException when the server changes or has none to give (try again next time). */
    suspend fun of(network: String): List<Junction> = lock.withLock {
        val server = serverOf()
        if (server != loadedFrom) {
            loaded.clear()
            loadedFrom = server
        }
        loaded[network] ?: run {
            val res = http.send("GET", "/tiles/junctions-$network.json", server = server)
            if (!res.ok) throw ApiException("junctions: HTTP ${res.status}")
            val junctions = parseJunctions(res.body)
            // A late answer must not supply the next server's router with this server's points.
            if (server != serverOf()) throw ApiException("junctions: server changed")
            loaded[network] = junctions
            junctions
        }
    }
}
