package org.openwebmap.app.core.trip

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.servedRegion
import org.openwebmap.app.core.geo.distanceM
import java.util.Locale
import kotlin.math.floor

/*
 * Planning a bike or walking trip by the numbers of a node network (fietsknooppunten,
 * wandelknooppunten, Knotenpunkte): "12 45 7" → the junctions with those numbers, each the one
 * nearest to the junction before. Numbers repeat across a country, so the first one is the one
 * nearest to where the trip starts. A port of the web app's trip/junctions.ts.
 */

/** A row in the cycling or hiking junction files. */
data class Junction(val at: LngLat, val ref: String)

/** At most this many junctions in one trip (a long day's ride). */
const val MAX_JUNCTIONS = 40

/** The first junction: within this of the start. */
private const val FIRST_MAX_M = 30_000.0

/** Junctions of a network are a few km apart; one further away is another place's. */
private const val HOP_MAX_M = 15_000.0

private val leadingZeros = Regex("^0+(?=.)")
private val validRef = Regex("^[0-9A-Za-z]{1,4}$")
private fun normalizeRef(ref: String) = ref.replace(leadingZeros, "").uppercase(Locale.ROOT)

/** Allow a final full stop in a message. Never skip an unreadable ref: it could be the destination. */
fun parseJunctionNumbers(text: String): List<String>? {
    val refs = text.trimEnd().removeSuffix(".")
        .replace(Regex("[٠-٩۰-۹]")) { it.value.single().digitToInt().toString() }
        .splitToSequence(Regex("[\\s\\p{Z},;،؛/>→–—-]+"))
        .filter(String::isNotEmpty)
        .take(MAX_JUNCTIONS + 1)
        .toList()
    return if (refs.all(validRef::matches)) refs.map(::normalizeRef) else null
}

sealed interface JunctionsResolved {
    data class Found(val points: List<LngLat>) : JunctionsResolved

    /** `after`: the number before it (none: the first wasn't near the start). */
    data class Missing(val missing: String, val after: String? = null) : JunctionsResolved
}

internal fun indexJunctions(junctions: List<Junction>) = junctions.groupBy({ normalizeRef(it.ref) }, { it.at })

internal class Coverage(val tile: String, val center: LngLat, val radiusM: Double)

/** Each number's nearest junction. null means this file cannot decide, even a miss. */
internal fun resolveJunctions(
    byRef: Map<String, List<LngLat>>,
    numbers: List<String>,
    near: LngLat,
    coverage: Coverage? = null,
): JunctionsResolved? {
    val points = ArrayList<LngLat>()
    var from = near
    numbers.forEachIndexed { i, n ->
        val max = if (i == 0) FIRST_MAX_M else HOP_MAX_M
        // Triangle inequality, with a metre to spare for rounding (web: junctions.ts).
        if (coverage != null && distanceM(coverage.center, from) + max + 1 > coverage.radiusM) return null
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

private fun junction(e: JsonElement, strict: Boolean = false): Junction? {
    val a = e as? JsonArray ?: return null
    val lon = a.getOrNull(0) as? JsonPrimitive ?: return null
    val lat = a.getOrNull(1) as? JsonPrimitive ?: return null
    val ref = a.getOrNull(2) as? JsonPrimitive ?: return null
    val at = LngLat(lon.doubleOrNull ?: return null, lat.doubleOrNull ?: return null)
    if (strict && (lon.isString || lat.isString || !at.isValid || !ref.isString || !validRef.matches(ref.content))) return null
    return Junction(at, ref.content)
}

/** `[[lon, lat, "ref"], …]` of the server's full file; empty for anything else. */
fun parseJunctions(text: String): List<Junction> = runCatching {
    Json.parseToJsonElement(text).jsonArray.mapNotNull { junction(it) }
}.getOrDefault(emptyList())

/** Keep the last cell of each network, or its full file once needed. */
class JunctionNetworks(private val http: Http, private val serverOf: () -> String) {
    private class NetworkFile(junctions: List<Junction>, val coverage: Coverage? = null) {
        val byRef = indexJunctions(junctions)
    }

    private val lock = Mutex()
    private var loadedFrom: String? = null
    private val loaded = HashMap<String, NetworkFile>()

    private suspend fun ensureCurrent(server: String) {
        currentCoroutineContext().ensureActive()
        if (server != serverOf()) throw ApiException("junctions: server changed")
    }

    /** Only the half-degree cell of the start goes in the URL (scripts/data/junction-tiles.ts). */
    private suspend fun local(server: String, tile: String, center: LngLat): NetworkFile? {
        return try {
            val res = http.send("GET", "/tiles/junctions/$tile.json", server = server)
            if (res.status != 200) return null
            val data = Json.parseToJsonElement(res.body).jsonObject
            if (data["tile"]?.jsonPrimitive?.content != tile) return null
            val radius = data["radiusM"]?.jsonPrimitive?.doubleOrNull?.takeIf { it.isFinite() } ?: return null
            // Never use a partial index, even if a missing file got an HTTP 200.
            val rows = data["junctions"]?.jsonArray ?: return null
            val junctions = rows.map { junction(it, strict = true) ?: return null }
            NetworkFile(junctions, Coverage(tile, center, radius))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
    }

    suspend fun resolve(network: String, numbers: List<String>, near: LngLat): JunctionsResolved {
        val server = serverOf()
        return lock.withLock {
            ensureCurrent(server)
            if (server != loadedFrom) {
                loaded.clear()
                loadedFrom = server
            }
            val cached = loaded[network]
            // An edit can move the start across a cell boundary and still be covered.
            if (cached != null) {
                resolveJunctions(cached.byRef, numbers, near, cached.coverage)?.let { return@withLock it }
            }
            val x = floor(near.lon * 2).toInt()
            val y = floor(near.lat * 2).toInt()
            val tile = "$network-$x-$y"
            if (cached?.coverage?.tile != tile && servedRegion.value.contains(near)) {
                val file = local(server, tile, LngLat((x + 0.5) / 2, (y + 0.5) / 2))
                ensureCurrent(server)
                if (file != null) {
                    loaded[network] = file
                    resolveJunctions(file.byRef, numbers, near, file.coverage)?.let { return@withLock it }
                }
            }
            // Restart from a single snapshot, even if the build changed between requests.
            val res = http.send("GET", "/tiles/junctions-$network.json", server = server)
            if (!res.ok) throw ApiException("junctions: HTTP ${res.status}")
            val full = NetworkFile(parseJunctions(res.body))
            ensureCurrent(server)
            loaded[network] = full
            checkNotNull(resolveJunctions(full.byRef, numbers, near))
        }
    }
}
