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
    private companion object {
        /** The threads that search the second and further regions of a query. */
        val pool: java.util.concurrent.ExecutorService = java.util.concurrent.Executors.newFixedThreadPool(3) { r ->
            Thread(r, "offline-search").apply { isDaemon = true }
        }
    }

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
        return if (l == "default" || engines.any { it.index.hasLanguage(l) }) l else "default"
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
        val bias = latLon(p)
        val sp = SearchParams(
            q = q,
            bias = bias,
            home = bias?.let { (lon, lat) -> countryAt(engines, lon, lat) },
            zoom = p.float("zoom")?.toInt()?.coerceIn(0, 18) ?: 12,
            scale = p.float("location_bias_scale")?.coerceIn(0.0, 1.0) ?: 0.4,
            limit = (p.int("limit") ?: 15).coerceIn(1, 50),
            lang = lang,
            tags = tags(p),
            bbox = p.get("bbox")?.let(::bbox),
            layers = layers(p),
            dedupe = p.get("dedupe") != "false",
        )
        // every region scored first: the typo retry only if none found a strong match
        var failed = 0
        val begun = LinkedHashMap<OfflineSearch, OfflineSearch.Pending>()
        for ((e, r) in engines.zip(inParallel(engines) { it.begin(sp) })) {
            r.onSuccess { begun[e] = it }.onFailure { x ->
                regions.failed(e, x)
                failed++
            }
        }
        if (failed == engines.size) throw NoAnswer()
        // … and similar streets, or a house near the village typed, only if none has the street typed
        val foundStreet = begun.values.any { it.foundStreet }
        val foundHouse = begun.values.any { it.foundHouse }
        var near = false
        if (begun.values.any { it.wantsVillage(foundHouse, foundStreet) }) {
            val searched = begun.keys.toList()
            for ((e, r) in searched.zip(inParallel(searched) { begun.getValue(it).lookNearVillage() })) {
                r.onSuccess { near = near || it }.onFailure { x ->
                    regions.failed(e, x)
                    begun.remove(e)
                }
            }
            if (begun.isEmpty()) throw NoAnswer()
        }
        val typo = !near && begun.values.none { it.strong }
        // A nearby or a well-known literal match in any region also rules out a local spelling retry.
        val onlyDistant = begun.values.all { it.onlyDistant }
        // … and a doctor in one puts off the far villages of another that only begin so
        val calledNear = begun.values.any { it.calledNear }
        return answer(begun.keys.toList(), sp.limit, lang, kindWord = isKind(normPhrase(sp.q))) {
            begun.getValue(it).finish(typo, foundStreet, calledNear, near, onlyDistant)
        }
    }

    /**
     * The country at a point: that of the nearest place or house of any region, null where none is
     * within 5 km (search.rs `country_at` looks 25 km far, which would take long on a phone whose
     * map shows a place outside its regions).
     */
    private fun countryAt(engines: List<OfflineSearch>, lon: Double, lat: Double): String? {
        val at = ReverseParams(lon = lon, lat = lat, radius = 5.0, limit = 1)
        val nearest = inParallel(engines) { e -> e.reverse(at).firstOrNull()?.let { it.score to e.index.info(it.target.doc)?.countryCode } }
        // (a region that can't be read is reported by the search itself)
        return nearest.mapNotNull { it.getOrNull() }.maxByOrNull { it.first }?.second?.lowercase()?.ifEmpty { null }
    }

    private fun reverse(engines: List<OfflineSearch>, p: Params): String {
        val (lon, lat) = latLon(p) ?: throw BadRequest("lat and lon are required")
        val lang = lang(engines, p)
        val tags = tags(p)
        val rp = ReverseParams(
            lon = lon,
            lat = lat,
            radius = (p.float("radius") ?: 1.0).coerceIn(0.0, MAX_RADIUS_KM),
            limit = (p.int("limit") ?: 1).coerceIn(1, if (tags.isEmpty()) 50 else 100),
            tags = tags,
            layers = layers(p),
            extra = p.list("osm_extra").map { ExtraFilter.parse(it) ?: throw BadRequest("Invalid format for osm_extra parameter.") },
        )
        // nearest first: a hit's score is minus its distance. Places of some kinds: a place the
        // index has under two of them (a café that is a bakery) once for each, as on the server
        // (the nearby list's chips then know both)
        return answer(engines, rp.limit, lang, byKind = rp.tags.isNotEmpty()) { it.reverse(rp) }
    }

    /**
     * The hits of every region, each with its identity, and the regions that answered. A region
     * that fails while being read (a damaged file) is left out and reported, the others answer;
     * all of them failing is no answer.
     */
    private fun candidates(engines: List<OfflineSearch>, byKind: Boolean, hits: (OfflineSearch) -> List<Hit>): Pair<List<Cand>, Set<OfflineSearch>> {
        val read = inParallel(engines) { e -> hits(e).map { h -> Cand(e, h, identity(e, h) + (if (byKind) kindOf(e, h) else ""), named(e, h)) } }
        val answered = HashSet<OfflineSearch>()
        val out = engines.zip(read).flatMap { (e, r) ->
            r.fold({
                answered += e
                it
            }) { x ->
                regions.failed(e, x)
                emptyList()
            }
        }
        if (answered.isEmpty()) throw NoAnswer()
        return out to answered
    }

    /**
     * `work` for each region, the regions side by side (a keystroke waits for the slowest
     * region, not for all of them one after another); a region's exception is its result, a
     * refused request is everyone's. Returns only once every region's work is done (the caller's
     * lease keeps their indexes open until then), also when one of them ran out of memory.
     */
    private fun <T> inParallel(engines: List<OfflineSearch>, work: (OfflineSearch) -> T): List<Result<T>> {
        fun one(e: OfflineSearch): Result<T> = try {
            Result.success(work(e))
        } catch (x: Throwable) {
            Result.failure(x)
        }
        val results = if (engines.size <= 1) {
            engines.map(::one)
        } else {
            val others = engines.drop(1).map { e -> pool.submit(java.util.concurrent.Callable { one(e) }) }
            val first = one(engines[0])
            // every helper waited for, also when this thread is interrupted meanwhile (then the
            // interruption is passed on once they are done)
            var interrupted: InterruptedException? = null
            val rest = others.map { f ->
                var r: Result<T>? = null
                while (r == null) {
                    r = try {
                        f.get()
                    } catch (x: java.util.concurrent.ExecutionException) {
                        Result.failure(x.cause ?: x)
                    } catch (x: InterruptedException) {
                        interrupted = interrupted ?: x
                        null
                    }
                }
                r
            }
            interrupted?.let {
                Thread.currentThread().interrupt()
                throw it
            }
            listOf(first) + rest
        }
        // an Error (no memory) or an interruption in a region's work: as if it happened here,
        // now that nothing runs any more
        results.firstNotNullOfOrNull { it.exceptionOrNull() as? Error }?.let { throw it }
        results.firstNotNullOfOrNull { it.exceptionOrNull() as? InterruptedException }?.let {
            Thread.currentThread().interrupt()
            throw it
        }
        results.firstNotNullOfOrNull { it.exceptionOrNull() as? BadRequest }?.let { throw it }
        return results
    }

    /** A place's kind as text (`|amenity=cafe`: the same in every region, unlike its number there). */
    private fun kindOf(e: OfflineSearch, h: Hit): String {
        if (h.target.isHn) return ""
        val kv = e.index.kv(h.target.doc)
        return "|" + e.index.kvKey.getOrElse(kv) { "" } + "=" + e.index.kvValue.getOrElse(kv) { "" }
    }

    private fun named(e: OfflineSearch, h: Hit): Boolean =
        h.target.isHn && e.index.housenumbers(h.target.doc).getOrNull(h.target.hn)?.named == true

    /**
     * What a hit is, the same in every region: a place by its OSM object; a house number by its
     * place's, else by its own (format 2), else by its street's and its number, else (a street
     * of numbers without a name, which has no OSM object) by its position and number.
     */
    internal fun identity(e: OfflineSearch, h: Hit): String {
        fun position() = "%.6f,%.6f".format(java.util.Locale.ROOT, h.lon, h.lat)
        if (!h.target.isHn) return e.index.info(h.target.doc)?.osm?.takeIf { it.isNotEmpty() } ?: position()
        val hn = e.index.housenumbers(h.target.doc).getOrNull(h.target.hn) ?: return position()
        if (hn.place >= 0) e.index.info(hn.place)?.osm?.takeIf { it.isNotEmpty() }?.let { return it }
        // its own OSM object: a named place's number of a place outside the region stands for
        // that place, as in its region; a bare one for itself, with its number (one object
        // tagged "11;13" is two numbers, as on the server; its second address, `named` too, is
        // another one than its first)
        hn.osm?.takeIf { it.isNotEmpty() }?.let { return if (hn.named) it else "$it#${hn.text}" }
        // (format 1) its street, the same OSM way in every region, and its number
        val street = e.index.info(h.target.doc)?.osm.orEmpty()
        return if (street.isNotEmpty()) "$street#${hn.text}" else "${position()}#${hn.text}"
    }

    /**
     * The merged best hits as the answer: features written only for them, each region's in
     * its guard. A region that fails there is left out and the merge done again without it;
     * all regions that answered failing is no answer.
     */
    private fun answer(
        engines: List<OfflineSearch>,
        limit: Int,
        lang: String,
        byKind: Boolean = false,
        /** The whole query is the word for a kind of place: said in the answer, as the server does. */
        kindWord: Boolean = false,
        hits: (OfflineSearch) -> List<Hit>,
    ): String {
        val (found, answered) = candidates(engines, byKind, hits)
        var left = found
        val healthy = HashSet(answered)
        while (true) {
            val best = mergeRegions(left, limit)
            val writing = best.map { it.engine }.distinct()
            val written = writing.zip(inParallel(writing) { e -> best.filter { it.engine === e }.associateWith { feature(e, it.hit, lang) } })
            val gone = written.filter { it.second.isFailure }
            if (gone.isEmpty()) {
                val features = written.flatMap { it.second.getOrThrow().entries }.associate { it.key to it.value }
                return buildJsonObject {
                    put("type", "FeatureCollection")
                    put("features", JsonArray(best.mapNotNull { features[it] }))
                    if (kindWord) put("kind_word", JsonPrimitive(true))
                }.toString()
            }
            for ((e, r) in gone) regions.failed(e, r.exceptionOrNull()!!)
            val dropped = gone.map { it.first }.toSet()
            healthy -= dropped
            if (healthy.isEmpty()) throw NoAnswer()
            // the others' hits (healthy regions without any included: an answer, maybe empty)
            left = left.filter { it.engine !in dropped }
        }
    }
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
    // an address's street in the other languages (format.rs `street_names`)
    fun streetNames(street: Map<String, String>?) {
        if (street == null) return
        val shown = localized(street, lang, false)
        val others = street.filterKeys { it != "old" }.values.flatMap { it.split(';') }.map(String::trim)
            .filter { it.isNotEmpty() && it != shown }.toSortedSet()
        if (others.isNotEmpty()) m["street_names"] = JsonArray(others.map(::JsonPrimitive))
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
        val name = localized(info.names, lang, true)
        prop("name", name)
        prop("local_name", info.names["default"]?.takeIf { it != name })
        // abbreviations and official names (format.rs `other_names`)
        val others = listOf("short", "official").mapNotNull { info.names[it] }.flatMap { it.split(';') }
        if (others.isNotEmpty()) m["other_names"] = JsonArray(others.map(::JsonPrimitive))
        address(info, info.street, 0 to 0)
        if (info.housenumber != null) streetNames(info.street)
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
        streetNames(info.names)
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

/** A region's hit, with what the merge needs of it (read in that region's guard). */
internal class Cand(val engine: OfflineSearch, val hit: Hit, val key: String, val named: Boolean)

/**
 * The best of all regions' hits (a hit's score is higher, or minus its distance), each place
 * once (by OSM object, else by street and number), ranked by its best score in any region (each
 * region scores with its own word counts). Shown as the place itself where a region has it, not
 * as a named place's number standing for it in a region the place is outside of.
 */
internal fun mergeRegions(found: List<Cand>, limit: Int): List<Cand> {
    val groups = LinkedHashMap<String, MutableList<Cand>>()
    for (c in found) groups.getOrPut(c.key) { ArrayList() } += c
    return groups.values
        .map { group -> group.maxOf { it.hit.score } to (group.filter { !it.named }.maxByOrNull { it.hit.score } ?: group.maxBy { it.hit.score }) }
        .sortedByDescending { it.first }
        .take(limit)
        .map { it.second }
}
