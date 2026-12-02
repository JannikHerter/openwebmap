package org.openwebmap.app.core.offline.search

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/*
 * The geocoder's HTTP answers (apps/geocoder/src/server.rs and format.rs) from the region search
 * indexes on the phone: the app's search code reads them like the server's, so it needs no
 * second way of reading results.
 */

/** The search indexes to search, held open while `block` runs. */
interface SearchEngines {
    fun <T> use(block: (List<OfflineSearch>) -> T): T

    /** A search in `engine` failed (the others answered without it). */
    fun failed(engine: OfflineSearch, e: Throwable) {}
}

/** The answer to a request: status and body (Photon's GeoJSON, or its error message). */
class GeocoderAnswer(val status: Int, val body: String)

/** Most values taken of a repeatable parameter (server.rs MAX_LIST). */
private const val MAX_LIST = 16

private class Params(private val all: List<Pair<String, String>>) {
    fun get(k: String): String? = all.firstOrNull { it.first == k }?.second?.takeIf { it.isNotEmpty() }

    fun list(k: String): List<String> = all.filter { it.first == k && it.second.isNotEmpty() }.map { it.second }.distinct().take(MAX_LIST)

    fun float(k: String): Double? {
        val v = get(k) ?: return null
        val d = v.trim().toDoubleOrNull()
        if (d == null || !d.isFinite()) throw BadRequest("Invalid value for '$k' parameter.")
        return d
    }

    fun int(k: String): Int? {
        val v = get(k) ?: return null
        return v.trim().toIntOrNull() ?: throw BadRequest("Invalid value for '$k' parameter.")
    }
}

private class BadRequest(message: String) : Exception(message)

private class NoAnswer : Exception()

/**
 * Searches the regions on the phone. Each region is searched on its own (their scores are made
 * the same way, so they mix); a place in two overlapping regions is shown once.
 */
class OfflineGeocoder(private val regions: SearchEngines) {
    /** Over engines that are never closed (tests, the benchmark). */
    constructor(engines: () -> List<OfflineSearch>) : this(
        object : SearchEngines {
            override fun <T> use(block: (List<OfflineSearch>) -> T): T = block(engines())
        },
    )

    fun answer(path: String, query: List<Pair<String, String>>): GeocoderAnswer = regions.use { engines ->
        // no index could be opened: no answer (the app says search needs a region), not "nothing found"
        if (engines.isEmpty()) return@use GeocoderAnswer(503, """{"message":"no search index"}""")
        try {
            when (path.substringAfterLast('/')) {
                "api" -> GeocoderAnswer(200, search(engines, Params(query)))
                "reverse" -> GeocoderAnswer(200, reverse(engines, Params(query)))
                else -> GeocoderAnswer(404, """{"message":"not found"}""")
            }
        } catch (e: BadRequest) {
            GeocoderAnswer(400, buildJsonObject { put("message", e.message) }.toString())
        } catch (_: NoAnswer) {
            GeocoderAnswer(503, """{"message":"no search index could be read"}""")
        }
    }

    private fun lang(engines: List<OfflineSearch>, p: Params): String {
        val l = p.get("lang") ?: return "default"
        return if (l == "default" || engines.any { l in it.index.languages }) l else "default"
    }

    private fun tags(p: Params): List<TagFilter> =
        p.list("osm_tag").map { TagFilter.parse(it) ?: throw BadRequest("Invalid format for osm_tag parameter.") }

    private fun layers(p: Params): List<String> = p.list("layer").onEach {
        if (it !in KINDS) throw BadRequest("Unknown layer type '$it'.")
    }

    private fun latLon(p: Params): Pair<Double, Double>? {
        val lon = p.float("lon")
        val lat = p.float("lat")
        return when {
            lon != null && lat != null && lon in -180.0..180.0 && lat in -90.0..90.0 -> lon to lat
            lon == null && lat == null -> null
            else -> throw BadRequest("Invalid or incomplete 'lat'/'lon' parameters.")
        }
    }

    private fun bbox(s: String): DoubleArray {
        val v = s.split(',').map { it.trim().toDoubleOrNull() ?: throw BadRequest("Invalid bbox") }
        if (v.size != 4 || v.any { !it.isFinite() } || kotlin.math.abs(v[0]) > 180 || kotlin.math.abs(v[2]) > 180 ||
            kotlin.math.abs(v[1]) > 90 || kotlin.math.abs(v[3]) > 90
        ) {
            throw BadRequest("Invalid bbox")
        }
        return doubleArrayOf(minOf(v[0], v[2]), minOf(v[1], v[3]), maxOf(v[0], v[2]), maxOf(v[1], v[3]))
    }

    private fun search(engines: List<OfflineSearch>, p: Params): String {
        val q = p.get("q").orEmpty()
        if (q.isBlank()) throw BadRequest("q parameter is required")
        val lang = lang(engines, p)
        val sp = SearchParams(
            q = q,
            bias = latLon(p),
            zoom = p.float("zoom")?.toInt()?.coerceIn(0, 18) ?: 12,
            scale = p.float("location_bias_scale")?.coerceIn(0.0, 1.0) ?: 0.4,
            limit = (p.int("limit") ?: 15).coerceIn(1, 50),
            lang = lang,
            tags = tags(p),
            bbox = p.get("bbox")?.let(::bbox),
            layers = layers(p),
            dedupe = p.get("dedupe") != "false",
        )
        return collection(merged(candidates(engines, lang) { it.search(sp) }, sp.limit))
    }

    private fun reverse(engines: List<OfflineSearch>, p: Params): String {
        val (lon, lat) = latLon(p) ?: throw BadRequest("lat and lon are required")
        val lang = lang(engines, p)
        val rp = ReverseParams(
            lon = lon,
            lat = lat,
            radius = (p.float("radius") ?: 1.0).coerceIn(0.0, MAX_RADIUS_KM),
            limit = (p.int("limit") ?: 1).coerceIn(1, 50),
            tags = tags(p),
            layers = layers(p),
        )
        // nearest first: a hit's score is minus its distance
        return collection(merged(candidates(engines, lang) { it.reverse(rp) }, rp.limit))
    }

    /** A region's hit, with what the merge and the answer need of it (read in that region's guard). */
    private class Cand(val hit: Hit, val key: String, val named: Boolean, val feature: JsonObject)

    /**
     * The hits of every region, each with its identity and its feature. A region that fails
     * while being read (a damaged file) is left out and reported, the others answer; all of
     * them failing is no answer.
     */
    private fun candidates(engines: List<OfflineSearch>, lang: String, hits: (OfflineSearch) -> List<Hit>): List<Cand> {
        var failed = 0
        val out = engines.flatMap { e ->
            try {
                hits(e).mapNotNull { h ->
                    feature(e, h, lang)?.let { f -> Cand(h, identity(e, h), named(e, h), f) }
                }
            } catch (x: BadRequest) {
                throw x
            } catch (x: Exception) {
                regions.failed(e, x)
                failed++
                emptyList()
            }
        }
        if (failed == engines.size) throw NoAnswer()
        return out
    }

    /**
     * The best of all regions' hits (a hit's score is higher, or minus its distance), each place
     * once (by OSM object, else by street and number): on a tie the place itself, not a named
     * place's number standing for it in a region the place is outside of.
     */
    private fun merged(found: List<Cand>, limit: Int): List<Cand> {
        val seen = HashSet<String>()
        val out = ArrayList<Cand>()
        for (c in found.sortedWith(compareBy<Cand>({ -it.hit.score }, { it.named }))) {
            if (!seen.add(c.key)) continue
            out += c
            if (out.size >= limit) break
        }
        return out
    }

    private fun named(e: OfflineSearch, h: Hit): Boolean =
        h.target.isHn && e.index.housenumbers(h.target.doc).getOrNull(h.target.hn)?.named == true

    private fun identity(e: OfflineSearch, h: Hit): String {
        val position = "%.6f,%.6f".format(java.util.Locale.ROOT, h.lon, h.lat)
        if (!h.target.isHn) return e.index.info(h.target.doc)?.osm?.takeIf { it.isNotEmpty() } ?: position
        val hn = e.index.housenumbers(h.target.doc).getOrNull(h.target.hn) ?: return position
        if (hn.place >= 0) e.index.info(hn.place)?.osm?.takeIf { it.isNotEmpty() }?.let { return it }
        // a named place's number of a place outside the region: the place, as in its region
        if (hn.named) hn.osm?.let { return it }
        // a bare house number: its street (the same OSM way in every region, whichever format
        // its file has) and number
        val street = e.index.info(h.target.doc)?.osm.orEmpty()
        return "$street#${hn.text}"
    }

    private fun collection(hits: List<Cand>): String = buildJsonObject {
        put("type", "FeatureCollection")
        put("features", JsonArray(hits.map { it.feature }))
    }.toString()
}

/** A feature as the server's format.rs writes it. */
fun feature(e: OfflineSearch, h: Hit, lang: String): JsonObject? {
    val index = e.index
    val m = LinkedHashMap<String, JsonElement>()
    fun prop(k: String, v: String?) {
        if (v != null) m[k] = JsonPrimitive(v)
    }
    fun address(info: DocInfo, street: Map<String, String>?, own: Pair<Int, Int>) {
        prop("street", street?.let { localized(it, lang, false) })
        // a house's own locality and district win over its street's
        val hasOwn = own.first != 0 || own.second != 0
        for ((i, k) in listOf("locality", "district", "city", "county", "state").withIndex()) {
            val id = when {
                i == 0 && hasOwn -> own.first
                i == 1 && hasOwn -> own.second
                else -> info.parts[i]
            }
            index.part(id)?.let { prop(k, localized(it, lang, false)) }
        }
        index.countries[info.countryCode.lowercase()]?.let { prop("country", localized(it, lang, false)) }
    }
    if (!h.target.isHn) {
        val id = h.target.doc
        val info = index.info(id) ?: return null
        osm(m, info.osm)
        val kv = index.kv(id)
        m["osm_key"] = JsonPrimitive(index.kvKey.getOrElse(kv) { "" })
        m["osm_value"] = JsonPrimitive(index.kvValue.getOrElse(kv) { "" })
        m["type"] = JsonPrimitive(KINDS.getOrElse(index.kind(id)) { "other" })
        prop("housenumber", info.housenumber)
        prop("name", localized(info.names, lang, true))
        address(info, info.street, 0 to 0)
        prop("postcode", info.postcode)
        m["countrycode"] = JsonPrimitive(info.countryCode)
        if (info.extra.isNotEmpty()) m["extra"] = JsonObject(info.extra.mapValues { JsonPrimitive(it.value) })
        info.extent?.let { x -> m["extent"] = buildJsonArray { x.forEach { add(it) } } }
    } else {
        val hn = index.housenumbers(h.target.doc).getOrNull(h.target.hn) ?: return null
        // the house number of a named place (a shop at "Alexanderplatz 1"): that place
        if (hn.place >= 0) return feature(e, Hit(Target(hn.place), h.score, h.lon, h.lat), lang)
        val info = index.info(h.target.doc) ?: return null
        hn.osm?.let { osm(m, it) }
        m["osm_key"] = JsonPrimitive("place")
        m["osm_value"] = JsonPrimitive("house")
        m["type"] = JsonPrimitive("house")
        m["housenumber"] = JsonPrimitive(hn.text)
        address(info, info.names, hn.locality to hn.district)
        prop("postcode", index.postcodeText(hn.postcode) ?: info.postcode)
        m["countrycode"] = JsonPrimitive(info.countryCode)
    }
    return buildJsonObject {
        put("type", "Feature")
        put("properties", JsonObject(m))
        putJsonObject("geometry") {
            put("type", "Point")
            putJsonArray("coordinates") {
                add(h.lon)
                add(h.lat)
            }
        }
    }
}

private fun osm(m: MutableMap<String, JsonElement>, o: String) {
    val id = o.drop(1).toLongOrNull() ?: return
    if (o.isEmpty()) return
    m["osm_type"] = JsonPrimitive(o.substring(0, 1))
    m["osm_id"] = JsonPrimitive(id)
}
