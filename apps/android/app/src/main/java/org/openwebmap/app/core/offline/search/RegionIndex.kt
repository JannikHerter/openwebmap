package org.openwebmap.app.core.offline.search

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.Inflater

/*
 * A region search index (the SQLite file apps/geocoder/src/offline.rs writes; its layout is
 * described there), opened for searching: the documents' records in memory, everything else
 * read when a search needs it and kept in small caches.
 */

/** The few SQL reads the index needs; Android's SQLite on the phone (data/OfflineSearchDb.kt). */
interface IndexDb {
    fun <T> query(sql: String, args: Array<String>, row: (IndexRow) -> T): List<T>
}

interface IndexRow {
    fun long(i: Int): Long
    fun text(i: Int): String
    fun blob(i: Int): ByteArray
}

/** The newest layout of the file this app reads (apps/geocoder/src/offline.rs FORMAT). */
const val SEARCH_INDEX_FORMAT = 2

/** The tables of the formats this app reads and the columns it reads of them (offline.rs). */
private val TABLES = listOf(
    "meta" to "k, v", "rec" to "i, z", "doc" to "b, z", "hn" to "b, z", "part" to "id, j", "pc" to "id, s",
    "nw" to "w, k, n, p", "npx" to "w, k, p", "cw" to "w, k, n, p", "cpx" to "w, k, n, p", "wl" to "b, z",
    "rev" to "c, d, s", "tri" to "t, p", "wiki" to "id, z",
)

/**
 * The layouts this app reads: 1 (house numbers without their own OSM object, a development
 * build's files) and 2.
 */
val SEARCH_INDEX_FORMATS = setOf(1, SEARCH_INDEX_FORMAT)

class UnsupportedIndexException(val format: Int) : Exception("search index format $format, this app reads $SEARCH_INDEX_FORMATS")

/** The file says something its format doesn't allow: damaged (or written by a broken build). */
class DamagedIndexException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** The kinds of documents (store.rs KINDS). */
val KINDS = arrayOf("house", "street", "locality", "district", "city", "county", "state", "country", "other")

const val F_STREET = 1
const val F_HIDDEN = 2
const val F_POSTCODE = 4
const val F_HAS_HN = 8
const val F_NO_NEARBY = 16

@Serializable
internal class DocJson(
    val o: String = "",
    val n: Map<String, String> = emptyMap(),
    val hn: String? = null,
    val s: Map<String, String>? = null,
    val a: List<Int> = emptyList(),
    val m: List<String> = emptyList(),
    val pc: String? = null,
    val cc: String = "",
    val x: Map<String, String> = emptyMap(),
    val e: List<Int>? = null,
    val h: Int = 0,
    val pts: List<List<Int>> = emptyList(),
)

/** A document's details (the server's store::Info). */
class DocInfo(
    /** "N123" / "W1" / "R7", empty if none */
    val osm: String,
    val names: Map<String, String>,
    val housenumber: String?,
    /** street names (for POIs and addresses; a street's own name is in `names`) */
    val street: Map<String, String>?,
    /** part ids of locality, district, city, county, state (0 = none) */
    val parts: IntArray,
    val postcode: String?,
    /** upper case */
    val countryCode: String,
    val extra: Map<String, String>,
    /** [min lon, max lat, max lon, min lat] */
    val extent: DoubleArray?,
    val housenumbers: Int,
    /** centroids of the other ways merged into this street: lon, lat pairs */
    val points: DoubleArray,
    /** folded names of the towns its address has besides `parts`: a village's municipality (none in older files) */
    val around: List<String> = emptyList(),
) {
    /** Without an airport's codes, for a query they don't count for (`airportCodesCount`). */
    fun withoutCodes(): DocInfo =
        if ("iata" !in names && "icao" !in names) this else with(names - "iata" - "icao")

    /**
     * For a typo search, which corrects words to those of a place's names, but not to its
     * abbreviations and official names, which nobody sees: "hhu düseldorf" is the university, but
     * "Verdun" not the town Verden (Aller), "Verden" for short (search.rs `only_typed_right`).
     */
    fun onlyTypedRight(words: Collection<String>): DocInfo {
        if ("short" !in names && "official" !in names) return this
        val left = names.toMutableMap()
        for (k in listOf("short", "official")) {
            val typed = names[k]?.split(';')?.filter { n -> normPhrase(n).split(' ').all { it in words } }.orEmpty()
            if (typed.isEmpty()) left -= k else left[k] = typed.joinToString(";")
        }
        return with(left)
    }

    private fun with(names: Map<String, String>) =
        DocInfo(osm, names, housenumber, street, parts, postcode, countryCode, extra, extent, housenumbers, points, around)
}

@Serializable
internal class WikiJson(val t: String = "", val p: String = "")

/** The first sentences of a Wikipedia article and its title. */
class WikiText(val text: String, val title: String)

/** A house number of a street. */
class Hn(
    val text: String,
    val lon: Double,
    val lat: Double,
    /** pc id, 0 = none */
    val postcode: Int,
    /** the named place at this address (document id), -1 = none */
    val place: Int,
    /** its own locality and district (part ids, 0 = none) */
    val locality: Int,
    val district: Int,
    /** its own OSM object ("N123"), null = none (a named place's number, or none in the data) */
    val osm: String? = null,
    /**
     * A named place's number whose place is outside the region (`osm` is the place's), or a
     * house's second address (`osm` is its own): never the answer to a reverse lookup.
     */
    val named: Boolean = false,
)

private val json = Json { ignoreUnknownKeys = true }

internal fun inflate(z: ByteArray): ByteArray = inflate(z, 0)

private fun inflate(
    z: ByteArray,
    offset: Int,
    buf: ByteArray = ByteArray((z.size * 4).coerceIn(1024, 64 * 1024)),
): ByteArray {
    // Most blocks fit in one pass. Only larger ones need an intermediate stream.
    var out: ByteArrayOutputStream? = null
    inflateInto(z, offset, buf) { n, done ->
        if (out == null && done) return buf.copyOf(n)
        val stream = out ?: ByteArrayOutputStream(buf.size).also { out = it }
        stream.write(buf, 0, n)
    }
    return out?.toByteArray() ?: ByteArray(0)
}

private inline fun inflateInto(z: ByteArray, offset: Int, buf: ByteArray, write: (Int, Boolean) -> Unit) {
    val inf = Inflater()
    try {
        inf.setInput(z, offset, z.size - offset)
        while (!inf.finished()) {
            val n = inf.inflate(buf)
            if (n == 0 && (inf.needsInput() || inf.needsDictionary())) break
            write(n, inf.finished())
        }
        // cut off: the stream (and its checksum) never ended
        if (!inf.finished()) throw java.util.zip.DataFormatException("zlib stream cut off")
    } finally {
        inf.end()
    }
}

/** Reads varints from a byte array. */
internal class Varints(val b: ByteArray, var at: Int = 0) {
    fun hasMore() = at < b.size
    fun next(): Long {
        var v = 0L
        var shift = 0
        while (true) {
            val x = b[at++].toInt() and 0xFF
            // (more than 64 bits: damage, not the number its low bits make)
            if (shift > 63 || (shift == 63 && x > 1)) throw DamagedIndexException("search index: a number of more than 64 bits")
            v = v or ((x and 0x7F).toLong() shl shift)
            if (x < 0x80) return v
            shift += 7
        }
    }
    fun int(): Int {
        val v = next()
        // (a number of the file's that no int holds: damage, not the int it would be cut to)
        if (v < 0 || v > Int.MAX_VALUE) throw DamagedIndexException("search index: number $v")
        return v.toInt()
    }
    fun zigzag(): Long {
        val v = next()
        return (v ushr 1) xor -(v and 1)
    }
    fun text(n: Int): String = String(b, at, n, Charsets.UTF_8).also { at += n }

    /** Skip the value while enforcing the same 64-bit limit as next(). */
    fun skip() {
        repeat(9) { if (b[at++] >= 0) return }
        if (b[at++].toInt() !in 0..1) throw DamagedIndexException("search index: a number of more than 64 bits")
    }
}

/**
 * Reads what a block of the file holds as its format lays it out: a block that doesn't (a varint
 * running past its end, a JSON line that isn't one) is a damaged file, not a bug of the reader.
 */
internal inline fun <T> structure(what: String, read: () -> T): T = try {
    read()
} catch (e: IndexOutOfBoundsException) {
    throw DamagedIndexException("search index: $what", e)
} catch (e: IllegalArgumentException) {
    // (kotlinx.serialization's errors are IllegalArgumentExceptions)
    throw DamagedIndexException("search index: $what", e)
} catch (e: NegativeArraySizeException) {
    throw DamagedIndexException("search index: $what", e)
}

/**
 * Ascending ids of delta-encoded postings, appended to `out`; each below `limit` (a short list
 * is raw, without a checksum: an id out of range is damage, not an id).
 */
internal fun decodePostings(p: ByteArray, out: IntList, limit: Int = Int.MAX_VALUE) = structure("postings") { decodePostingsOf(p, out, limit) }

private fun decodePostingsOf(p: ByteArray, out: IntList, limit: Int) {
    if (p.isEmpty()) return
    val kind = p[0].toInt()
    if (kind != 0 && kind != 1) throw DamagedIndexException("search index: postings of kind $kind")
    val r = if (kind == 1) Varints(inflate(p, 1)) else Varints(p, 1)
    var prev = 0
    var first = true
    while (r.hasMore()) {
        val v = r.int()
        prev = if (first) v else prev + v
        first = false
        if (v < 0 || prev < 0 || prev >= limit) throw DamagedIndexException("search index: posting $prev of $limit")
        out.add(prev)
    }
}

/** A growable list of ints without boxing. */
class IntList(capacity: Int = 16) {
    var data = IntArray(capacity)
    var size = 0
    fun add(v: Int) {
        if (size == data.size) data = data.copyOf(maxOf(16, size * 2))
        data[size++] = v
    }
    fun addAll(v: IntArray) {
        if (size + v.size > data.size) data = data.copyOf(maxOf(16, size * 2, size + v.size))
        v.copyInto(data, size)
        size += v.size
    }
    fun toArray(): IntArray = data.copyOf(size)
}

/** A small least-recently-used cache. */
internal class Lru<K, V>(private val max: Int) : LinkedHashMap<K, V>(16, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, V>?) = size > max
}

/** A block of documents: its JSON lines and where each starts. */
private class DocBlock(val bytes: ByteArray, val starts: IntArray) {
    fun document(i: Int): DocJson {
        val line = String(bytes, starts[i], starts[i + 1] - starts[i] - 1, Charsets.UTF_8)
        return json.decodeFromString<DocJson>(line)
    }
}

private fun IndexDb.readBlock(b: Int, docs: Int, docBlock: Int, buffer: ByteArray): DocBlock {
    val z = query("SELECT z FROM doc WHERE b = ?", arrayOf(b.toString())) { it.blob(0) }.firstOrNull()
        ?: throw DamagedIndexException("search index: no block $b")
    val bytes = inflate(z, 0, buffer)
    val starts = IntList(minOf(docBlock, bytes.size) + 1)
    starts.add(0)
    for (i in bytes.indices) if (bytes[i] == '\n'.code.toByte()) starts.add(i + 1)
    // One line per document, each ended: a missing line would shift the others
    // onto their neighbours' records (including their Wikipedia texts).
    val lines = minOf(docBlock, docs - b * docBlock)
    if (starts.size != lines + 1 || bytes.last() != '\n'.code.toByte()) {
        throw DamagedIndexException("search index: block $b has ${starts.size - 1} documents, not $lines")
    }
    return DocBlock(bytes, starts.toArray())
}

private fun IndexDb.readWiki(id: Int): Map<String, WikiText> {
    val z = query("SELECT z FROM wiki WHERE id = ?", arrayOf(id.toString())) { it.blob(0) }.firstOrNull() ?: return emptyMap()
    return structure("wiki $id") {
        json.decodeFromString<Map<String, WikiJson>>(inflate(z).decodeToString()).mapValues { WikiText(it.value.t, it.value.p) }
    }
}

/**
 * One online card mustn't open a whole region for search (20 bytes per document).
 * Check just its z16 cell and decode only candidates with an article, in importance
 * order. A miss can still use the wider offline search if the request fails.
 */
internal fun IndexDb.wikiInCell(lon: Double, lat: Double, matches: (DocJson) -> Boolean): Map<String, WikiText> {
    val meta = query("SELECT k, v FROM meta WHERE k IN ('format','docs','doc_block','wiki_texts')", emptyArray()) {
        it.text(0) to it.text(1).toIntOrNull()
    }.toMap()
    if (meta["format"] !in SEARCH_INDEX_FORMATS || (meta["wiki_texts"] ?: 0) <= 0) return emptyMap()
    val docs = meta["docs"]?.takeIf { it > 0 } ?: return emptyMap()
    val blockSize = meta["doc_block"]?.takeIf { it > 0 } ?: return emptyMap()
    val (x, y) = tile(lon, lat, REV_ZOOM)
    val ids = IntList()
    query("SELECT d FROM rev WHERE c = ?", arrayOf(revCell(x, y).toString())) { decodePostings(it.blob(0), ids, docs) }
    if (ids.size == 0) return emptyMap()
    // Only validated integer document ids from the cell, never search text.
    val candidates = query("SELECT id FROM wiki WHERE id IN (${ids.toArray().joinToString(",")}) ORDER BY id", emptyArray()) { it.long(0).toInt() }
    val buffer = ByteArray(64 * 1024)
    for ((b, group) in candidates.groupBy { it / blockSize }) {
        val block = readBlock(b, docs, blockSize, buffer)
        for (id in group) if (matches(block.document(id % blockSize))) return readWiki(id)
    }
    return emptyMap()
}

class RegionIndex(private val db: IndexDb) {
    val format: Int
    val region: String
    /** Languages every place has names in. */
    val languages: List<String>
    /** More languages, of towns, regions, countries and well-known places. */
    private val placeLanguages: List<String>
    /** country code (lower case) → names */
    val countries: Map<String, Map<String, String>>

    /** How the region's countries write addresses. */
    val rules: AddressRules
    /** kv id → key, value */
    val kvKey: Array<String>
    val kvValue: Array<String>
    val docs: Int
    private val docBlock: Int
    private val wordBlock: Int
    /** west, south, east, north */
    val bbox: DoubleArray
    private val recs: ByteBuffer
    private val hasWiki: Boolean

    /** Cached z16 tiles (x << 16 | y), shared by searches at every level. */
    private val tiles: IntArray

    init {
        // (the one table every format has: without it, damage; the others are its format's)
        val meta = try {
            db.query("SELECT k, v FROM meta", emptyArray()) { it.text(0) to it.text(1) }.toMap()
        } catch (e: Exception) {
            throw DamagedIndexException("search index: no meta", e)
        }
        // (no format, or none that is a number: not a file of some other format, a damaged one)
        format = meta["format"]?.toIntOrNull() ?: throw DamagedIndexException("search index: no format")
        if (format !in SEARCH_INDEX_FORMATS) throw UnsupportedIndexException(format)
        // its tables (SQLite finds nothing wrong with a file that lacks one; formats 1 and 2
        // have the same), the Wikipedia texts' only if it has them
        hasWiki = db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'wiki'", emptyArray()) { it.text(0) }.isNotEmpty()
        // SQLite resolves every column when preparing this query. Validate all tables in
        // one cursor, without reading rows or creating a cursor window for each table.
        val schema = TABLES.filter { hasWiki || it.first != "wiki" }
            .joinToString(" UNION ALL ", postfix = " LIMIT 0") { (table, columns) -> "SELECT 1 FROM (SELECT $columns FROM $table)" }
        try {
            db.query(schema, emptyArray()) { }
        } catch (e: Exception) {
            throw DamagedIndexException("search index: missing table or column", e)
        }
        // (read through SQLite first: its errors are its own, what follows is the file's content)
        val recBlobs = db.query("SELECT z FROM rec ORDER BY i", emptyArray()) { it.blob(0) }
        // the values a file of this format must have, as it must have them: else it is damaged
        fun damaged(e: Exception): Nothing = throw DamagedIndexException("search index: ${e.message}", e)
        try {
            region = meta["region"].orEmpty()
            languages = json.decodeFromString<List<String>>(meta["languages"] ?: "[]")
            countries = json.decodeFromString<Map<String, Map<String, String>>>(meta["countries"] ?: "{}")
            placeLanguages = json.decodeFromString<List<String>>(meta["place_languages"] ?: "[]")
            rules = AddressRules.parse(meta["address_rules"], meta["country_words"])
            val kv = json.decodeFromString<List<String>>(meta["kv"] ?: "[]")
            kvKey = Array(kv.size) { kv[it].substringBefore('=') }
            kvValue = Array(kv.size) { kv[it].substringAfter('=', "") }
            docs = meta["docs"]?.toIntOrNull() ?: 0
            docBlock = meta["doc_block"]?.toIntOrNull()?.takeIf { it > 0 } ?: error("no doc_block")
            wordBlock = meta["word_block"]?.toIntOrNull()?.takeIf { it > 0 } ?: error("no word_block")
            bbox = json.decodeFromString<List<Double>>(meta["bbox"] ?: "[0,0,0,0]").toDoubleArray()
            // the records of all documents, as the server's docs.bin (16 bytes each)
            recs = ByteBuffer.allocateDirect(docs * REC_SIZE).order(ByteOrder.LITTLE_ENDIAN)
            // Write directly to the final buffer. Real regions can have millions of records.
            val buf = ByteArray(recs.capacity().coerceIn(1, 64 * 1024))
            for (z in recBlobs) inflateInto(z, 0, buf) { n, _ -> recs.put(buf, 0, n) }
            if (recs.position() != docs * REC_SIZE) error("${recs.position() / REC_SIZE} records for $docs documents")
            tiles = IntArray(docs)
        } catch (e: Exception) {
            damaged(e)
        }
    }

    fun tile16(id: Int): Int {
        // A region can contain millions of places. Project only the candidates
        // a search checks against a map cell. Concurrent readers compute the
        // same packed Int. The actual tile (0, 0) just stays uncached.
        val cached = tiles[id]
        if (cached != 0) return cached
        val packed = tileXY(lon(id), lat(id), REV_ZOOM) { x, y -> (x shl 16) or y }
        tiles[id] = packed
        return packed
    }

    fun lon(id: Int): Double = recs.getInt(id * REC_SIZE) / 1e7
    fun lat(id: Int): Double = recs.getInt(id * REC_SIZE + 4) / 1e7
    fun importance(id: Int): Double = recs.getFloat(id * REC_SIZE + 8).toDouble()
    fun kv(id: Int): Int = recs.getShort(id * REC_SIZE + 12).toInt() and 0xFFFF
    fun kind(id: Int): Int = recs.get(id * REC_SIZE + 14).toInt() and 0xFF
    fun flags(id: Int): Int = recs.get(id * REC_SIZE + 15).toInt() and 0xFF

    // ---- documents and house numbers ---------------------------------------------------------

    /** A block of streets' house numbers: where each street's begin (-1: none). */
    private class HnBlock(val bytes: ByteArray, val starts: IntArray)

    // Shared only by the two synchronized block readers. Cached blocks own their bytes.
    private val blockBuffer by lazy { ByteArray(64 * 1024) }
    // Nearby cells often need different streets from the same blocks. Keep more
    // of the compact blocks and fewer streets expanded into objects and strings.
    private val docBlocks = Lru<Int, DocBlock>(128)
    private val docCache = Lru<Int, DocInfo>(4096)
    private val hnBlocks = Lru<Int, HnBlock>(128)
    private val hnCache = Lru<Int, Array<Hn>>(512)
    private val partCache = HashMap<Int, Map<String, String>?>()
    private val pcCache = HashMap<Int, String?>()

    @Synchronized
    fun info(id: Int): DocInfo? {
        if (id < 0 || id >= docs) return null
        docCache[id]?.let { return it }
        val b = id / docBlock
        val block = docBlocks[b] ?: db.readBlock(b, docs, docBlock, blockBuffer).also { docBlocks[b] = it }
        return structure("document $id") { toInfo(block.document(id % docBlock)) }.also { docCache[id] = it }
    }

    private fun toInfo(d: DocJson) = DocInfo(
        osm = d.o,
        names = d.n,
        housenumber = d.hn,
        street = d.s,
        parts = IntArray(5) { d.a.getOrElse(it) { 0 } },
        postcode = d.pc,
        countryCode = d.cc,
        extra = d.x,
        extent = d.e?.takeIf { it.size == 4 }?.map { it / 1e6 }?.toDoubleArray(),
        housenumbers = d.h,
        points = DoubleArray(d.pts.size * 2) { i -> d.pts[i / 2].getOrElse(i % 2) { 0 } / 1e6 },
        around = d.m,
    )

    /** The house numbers of a street (sorted by normalized number), empty if it has none. */
    @Synchronized
    fun housenumbers(street: Int): Array<Hn> {
        hnCache[street]?.let { return it }
        val b = street / docBlock
        val block = hnBlocks[b] ?: run {
            val z = db.query("SELECT z FROM hn WHERE b = ?", arrayOf(b.toString())) { it.blob(0) }.firstOrNull()
            (if (z == null) HnBlock(ByteArray(0), IntArray(0)) else structure("house numbers") { indexHnBlock(inflate(z, 0, blockBuffer)) }).also { hnBlocks[b] = it }
        }
        val at = block.starts.getOrNull(street % docBlock) ?: -1
        val out = if (at < 0) emptyArray() else structure("house numbers") { decodeStreet(street, Varints(block.bytes, at)) }
        // as many as its document says it has: numbers lost are damage, not a street without any
        val listed = info(street)?.housenumbers ?: 0
        if (out.size != listed) throw DamagedIndexException("search index: street $street has ${out.size} house numbers, not $listed")
        hnCache[street] = out
        return out
    }

    /** Where each street of a block begins (the streets' numbers are skipped, not decoded). */
    private fun indexHnBlock(bytes: ByteArray): HnBlock {
        val r = Varints(bytes)
        val starts = IntArray(docBlock) { -1 }
        repeat(r.int()) {
            val at = r.at
            val local = r.int()
            starts[local] = at
            repeat(r.int()) {
                val len = r.int() // the number's text
                r.at += len
                r.skip()
                r.skip()
                val flags = r.b[r.at++].toInt()
                // a flag this app doesn't know: data it can't skip
                if (flags and HN_KNOWN.inv() != 0) throw DamagedIndexException("house number flags $flags")
                if (flags and HN_PC != 0) r.skip()
                if (flags and HN_PLACE != 0) r.skip()
                if (flags and HN_PARTS != 0) {
                    r.skip()
                    r.skip()
                }
                if (flags and HN_OSM != 0) r.skip()
            }
        }
        return HnBlock(bytes, starts)
    }

    private fun decodeStreet(street: Int, r: Varints): Array<Hn> {
        r.int() // its index in the block
        val count = r.int()
        var lon = roundAway(recs.getInt(street * REC_SIZE) / 10.0)
        var lat = roundAway(recs.getInt(street * REC_SIZE + 4) / 10.0)
        var pc = 0
        var loc = 0
        var dist = 0
        var osm = 0L
        return Array(count) {
            val text = r.text(r.int())
            lon += r.zigzag()
            lat += r.zigzag()
            val flags = r.b[r.at++].toInt()
            if (flags and HN_PC != 0) pc = r.int()
            val place = if (flags and HN_PLACE != 0) r.int() else -1
            if (flags and HN_PARTS != 0) {
                loc = r.int()
                dist = r.int()
            }
            var own: String? = null
            if (flags and HN_OSM != 0) {
                osm += r.zigzag()
                own = when ((osm and 3L).toInt()) {
                    1 -> "N"
                    2 -> "W"
                    3 -> "R"
                    else -> null
                }?.let { it + (osm ushr 2) }
            }
            Hn(text, lon / 1e6, lat / 1e6, pc, place, loc, dist, own, named = flags and HN_NAMED != 0)
        }
    }

    @Synchronized
    fun part(id: Int): Map<String, String>? {
        if (id <= 0) return null
        return partCache.getOrPut(id) {
            // (the parts are numbered 1… without gaps: a number without its part is damage)
            val j = db.query("SELECT j FROM part WHERE id = ?", arrayOf(id.toString())) { it.text(0) }.firstOrNull()
                ?: throw DamagedIndexException("search index: no address part $id")
            structure("address part $id") { json.decodeFromString<Map<String, String>>(j) }
        }
    }

    @Synchronized
    fun postcodeText(id: Int): String? {
        if (id <= 0) return null
        return pcCache.getOrPut(id) {
            db.query("SELECT s FROM pc WHERE id = ?", arrayOf(id.toString())) { it.text(0) }.firstOrNull()
                ?: throw DamagedIndexException("search index: no postcode $id")
        }
    }

    // ---- postings ------------------------------------------------------------------------------

    private fun postings(sql: String, args: Array<String>, limit: Int = docs): IntArray {
        val out = IntList(256)
        db.query(sql, args) { it.blob(0) }.forEach { decodePostings(it, out, limit) }
        return out.toArray()
    }

    /** Documents with this whole name word (the server's `nf` field). */
    fun nameWord(w: String): IntArray = postings("SELECT p FROM nw WHERE w = ? ORDER BY k", arrayOf(w))

    /**
     * Documents with any of these name words (word ids, ascending), ascending. A word's id is
     * its rank in `nw`: neighbouring ids are one range of rows, read with one query (a word
     * being typed has thousands of similar words, mostly in runs: "sc…", "sh…").
     */
    fun nameWords(ids: IntArray): IntArray {
        if (ids.isEmpty()) return IntArray(0)
        val list = words()
        val out = IntList(1024)
        var i = 0
        while (i < ids.size) {
            var j = i
            while (j + 1 < ids.size && ids[j + 1] == ids[j] + 1) j++
            val first = list.get(ids[i])
            val last = list.get(ids[j])
            if (first != null && last != null) {
                val rows = if (i == j) {
                    db.query("SELECT p FROM nw WHERE w = ?", arrayOf(first)) { it.blob(0) }
                } else {
                    db.query("SELECT p FROM nw WHERE w >= ? AND w <= ?", arrayOf(first, last)) { it.blob(0) }
                }
                for (p in rows) decodePostings(p, out, docs)
            }
            i = j + 1
        }
        return sortedDistinct(out.toArray())
    }

    fun nameWordCount(w: String): Int =
        db.query("SELECT n FROM nw WHERE w = ? AND k = 0", arrayOf(w)) { it.long(0).toInt() }.firstOrNull() ?: 0

    fun ctxWord(w: String): IntArray = postings("SELECT p FROM cw WHERE w = ? ORDER BY k", arrayOf(w))

    /** Documents with any of these address words, ascending. */
    fun ctxWords(words: Collection<String>): IntArray {
        val out = IntList(1024)
        // (SQLite takes 999 arguments at most)
        for (some in words.chunked(500)) {
            val marks = some.joinToString(",") { "?" }
            db.query("SELECT p FROM cw WHERE w IN ($marks)", some.toTypedArray()) { it.blob(0) }.forEach { decodePostings(it, out, docs) }
        }
        return sortedDistinct(out.toArray())
    }

    /**
     * The address words that are no name word, which the typo search's word list lacks: a town
     * whose own point is outside the region, a country in another language. Few (262 of 70,000 in
     * Baden-Württemberg, besides postcodes), read at the first search for an address with a typo.
     */
    val addressOnlyWords: List<String> by lazy {
        // (in SQLite: a region of the Netherlands has hundreds of thousands of address words, postcodes)
        db.query("SELECT w FROM cw WHERE k = 0 AND NOT EXISTS (SELECT 1 FROM nw WHERE nw.w = cw.w AND nw.k = 0)", emptyArray()) { it.text(0) }
    }

    /** Whether names in this language are in the index, at least the towns'. */
    fun hasLanguage(l: String) = l in languages || l in placeLanguages

    /** The country's names that its places are found by (countries.rs `indexed_names`). */
    fun indexedCountryNames(cc: String): Collection<String> {
        val own = rules.languages(cc)
        return countries[cc].orEmpty().filterKeys { it !in placeLanguages || it in languages || it in own }.values
    }

    fun ctxWordCount(w: String): Int =
        db.query("SELECT n FROM cw WHERE w = ? AND k = 0", arrayOf(w)) { it.long(0).toInt() }.firstOrNull() ?: 0

    /**
     * Documents with a name word starting with `prefix` (the server's `n` field): of one to three
     * characters stored as such, longer ones from the words.
     */
    fun namePrefix(prefix: String): IntArray {
        val n = prefix.codePointCount(0, prefix.length)
        if (n <= 3) return postings("SELECT p FROM npx WHERE w = ? ORDER BY k", arrayOf(prefix))
        return unionOfRange("nw", prefix)
    }

    /** Documents with an address word starting with `prefix` (the server's `c` field). */
    fun ctxPrefix(prefix: String): IntArray {
        val n = prefix.codePointCount(0, prefix.length)
        if (n <= 3) return postings("SELECT p FROM cpx WHERE w = ? ORDER BY k", arrayOf(prefix))
        return unionOfRange("cw", prefix)
    }

    /**
     * How many documents have an address word starting with `prefix`: exact up to three
     * characters, else the sum over the words (a document with two of them counts twice), at
     * most all documents. For the words' rarity only.
     */
    fun ctxPrefixCount(prefix: String): Int {
        val n = prefix.codePointCount(0, prefix.length)
        val sql = if (n <= 3) "SELECT n FROM cpx WHERE w = ? AND k = 0" else "SELECT SUM(n) FROM cw WHERE w >= ? AND w < ? AND k = 0"
        val args = if (n <= 3) arrayOf(prefix) else arrayOf(prefix, prefix + END)
        return minOf(docs.toLong(), db.query(sql, args) { it.long(0) }.firstOrNull() ?: 0L).toInt()
    }

    private fun unionOfRange(table: String, prefix: String): IntArray {
        val lists = ArrayList<IntArray>()
        val out = IntList(256)
        var lastWord: String? = null
        db.query("SELECT w, p FROM $table WHERE w >= ? AND w < ? ORDER BY w, k", arrayOf(prefix, prefix + END)) {
            it.text(0) to it.blob(1)
        }.forEach { (w, p) ->
            if (w != lastWord && out.size > 0) {
                lists += out.toArray()
                out.size = 0
            }
            lastWord = w
            decodePostings(p, out, docs)
        }
        if (out.size > 0) lists += out.toArray()
        return unionAll(lists)
    }

    /** The documents and streets with house numbers of a z16 cell. */
    fun revCell(cell: Long): Pair<IntArray, IntArray> =
        db.query("SELECT d, s FROM rev WHERE c = ?", arrayOf(cell.toString())) {
            val d = IntList(32)
            decodePostings(it.blob(0), d, docs)
            val s = IntList(8)
            decodePostings(it.blob(1), s, docs)
            d.toArray() to s.toArray()
        }.firstOrNull() ?: (IntArray(0) to IntArray(0))

    /** The rev cells of a column x from row y0 to y1. */
    fun revColumn(x: Int, y0: Int, y1: Int): List<Pair<IntArray, IntArray>> {
        val lo = (x.toLong() shl 16) or y0.toLong()
        val hi = (x.toLong() shl 16) or y1.toLong()
        return db.query("SELECT d, s FROM rev WHERE c >= ? AND c <= ?", arrayOf(lo.toString(), hi.toString())) {
            val d = IntList(32)
            decodePostings(it.blob(0), d, docs)
            val s = IntList(8)
            decodePostings(it.blob(1), s, docs)
            d.toArray() to s.toArray()
        }
    }

    // ---- Wikipedia's texts ---------------------------------------------------------------------

    /** The short Wikipedia texts of a document by language (none: empty). */
    fun wiki(id: Int): Map<String, WikiText> = if (hasWiki) db.readWiki(id) else emptyMap()

    // ---- typos ---------------------------------------------------------------------------------

    /** Word ids of the name words with this three-character chunk. */
    // (word ids: the caller checks them against the word list, loaded only for typos)
    fun trigramWords(t: String): IntArray = postings("SELECT p FROM tri WHERE t = ?", arrayOf(t), Int.MAX_VALUE)

    /** All name words by id (their rank in `nw`): loaded at the first typo search. */
    private var wordList: WordList? = null

    @Synchronized
    fun words(): WordList = wordList ?: run {
        val bytes = java.io.ByteArrayOutputStream()
        db.query("SELECT z FROM wl ORDER BY b", emptyArray()) { it.blob(0) }.forEachIndexed { i, z ->
            if (i > 0) bytes.write('\n'.code)
            bytes.write(inflate(z))
        }
        WordList(bytes.toByteArray()).also { wordList = it }
    }

    /** A name word by its id. */
    fun word(id: Int): String? = words().get(id)

    companion object {
        const val REC_SIZE = 16
        private const val HN_PC = 1
        private const val HN_PLACE = 2
        private const val HN_PARTS = 4
        private const val HN_OSM = 8
        private const val HN_NAMED = 16
        private const val HN_KNOWN = HN_PC or HN_PLACE or HN_PARTS or HN_OSM or HN_NAMED
        /** Above every character: the end of a range of words with a prefix. */
        private const val END = "􏿿"
    }
}

/** Rust's `f64::round`: halves away from zero. */
private fun roundAway(v: Double): Long = if (v < 0) -Math.round(-v) else Math.round(v)

// ---- sorted id sets ----------------------------------------------------------------------------

/** The union of ascending id lists, ascending and without repeats. */
fun unionAll(lists: List<IntArray>): IntArray {
    var level = lists.filter { it.isNotEmpty() }
    if (level.isEmpty()) return IntArray(0)
    // merged in pairs, round by round: each id is copied once per round
    while (level.size > 1) {
        level = level.chunked(2).map { if (it.size == 2) union2(it[0], it[1]) else it[0] }
    }
    return level[0]
}

private fun union2(a: IntArray, b: IntArray): IntArray {
    val out = IntArray(a.size + b.size)
    var i = 0
    var j = 0
    var n = 0
    while (i < a.size && j < b.size) {
        val x = a[i]
        val y = b[j]
        when {
            x < y -> { out[n++] = x; i++ }
            y < x -> { out[n++] = y; j++ }
            else -> { out[n++] = x; i++; j++ }
        }
    }
    while (i < a.size) out[n++] = a[i++]
    while (j < b.size) out[n++] = b[j++]
    return if (n == out.size) out else out.copyOf(n)
}

/** The words of a region, separated by newlines, with where each starts. */
class WordList(private val bytes: ByteArray) {
    private val starts: IntArray
    init {
        val s = IntList(bytes.size / 8)
        s.add(0)
        for (i in bytes.indices) if (bytes[i] == '\n'.code.toByte()) s.add(i + 1)
        s.add(bytes.size + 1)
        starts = s.toArray()
    }
    val size: Int get() = starts.size - 1

    /** Length in bytes (UTF-8): a word's length in characters when it is ASCII. */
    fun byteLength(id: Int): Int = starts[id + 1] - starts[id] - 1

    fun get(id: Int): String? {
        if (id < 0 || id >= size) return null
        return String(bytes, starts[id], byteLength(id), Charsets.UTF_8)
    }

    /**
     * Word `id` against `key` in the list's order (UTF-8 bytes, unsigned: Rust's and SQLite's);
     * with `prefix`, a word that starts with `key` counts as equal.
     */
    private fun compare(id: Int, key: ByteArray, prefix: Boolean): Int {
        val from = starts[id]
        val n = byteLength(id)
        for (k in 0 until minOf(n, key.size)) {
            val c = (bytes[from + k].toInt() and 0xff) - (key[k].toInt() and 0xff)
            if (c != 0) return c
        }
        return if (prefix && n >= key.size) 0 else n - key.size
    }

    /** The first id whose word is not below `key` (with `prefix`: whose word is above all words starting with it). */
    private fun bound(key: ByteArray, prefix: Boolean, above: Boolean, from: Int = 0, to: Int = size): Int {
        var lo = from
        var hi = to
        while (lo < hi) {
            val mid = (lo + hi) ushr 1
            val c = compare(mid, key, prefix)
            if (c < 0 || (above && c == 0)) lo = mid + 1 else hi = mid
        }
        return lo
    }

    /** The id of `word`, or -1. */
    fun find(word: String): Int {
        val key = word.toByteArray(Charsets.UTF_8)
        val i = bound(key, prefix = false, above = false)
        return if (i < size && compare(i, key, false) == 0) i else -1
    }

    /** The ids of the words that start with `prefix` (consecutive: the list is sorted). */
    fun startingWith(prefix: String): IntRange {
        val key = prefix.toByteArray(Charsets.UTF_8)
        val first = bound(key, prefix = true, above = false)
        // Most substitutions tried by the typo search find no matching words.
        if (first == size || compare(first, key, true) != 0) return IntRange.EMPTY
        return first until bound(key, prefix = true, above = true, from = first + 1)
    }

    private val initials by lazy { nextLetters("") }

    /** The code points that actually follow this prefix in a name word. */
    internal fun lettersAfter(prefix: String): IntArray = if (prefix.isEmpty()) initials else nextLetters(prefix)

    private fun nextLetters(prefix: String): IntArray {
        val range = startingWith(prefix)
        if (range.isEmpty()) return IntArray(0)
        val out = IntList()
        var i = range.first
        while (i <= range.last) {
            val word = get(i) ?: break
            i++
            if (word.length <= prefix.length) continue
            val c = word.codePointAt(prefix.length)
            out.add(c)
            // All the words with this next letter are consecutive in the list. Skip the group.
            val key = word.substring(0, prefix.length + Character.charCount(c)).toByteArray(Charsets.UTF_8)
            i = bound(key, prefix = true, above = true, from = i, to = range.last + 1)
        }
        return out.toArray()
    }
}

/** The ids sorted, each once. */
internal fun sortedDistinct(ids: IntArray): IntArray {
    if (ids.isEmpty()) return ids
    ids.sort()
    var n = 1
    for (k in 1 until ids.size) if (ids[k] != ids[n - 1]) ids[n++] = ids[k]
    return if (n == ids.size) ids else ids.copyOf(n)
}

/** Ids in both ascending lists. */
fun intersect(a: IntArray, b: IntArray): IntArray {
    if (a.isEmpty() || b.isEmpty()) return IntArray(0)
    // a few ids in a long list: looked up instead of walked past
    if (a.size * 32 < b.size) return lookup(a, b)
    if (b.size * 32 < a.size) return lookup(b, a)
    val out = IntArray(minOf(a.size, b.size))
    var i = 0
    var j = 0
    var n = 0
    while (i < a.size && j < b.size) {
        when {
            a[i] < b[j] -> i++
            a[i] > b[j] -> j++
            else -> { out[n++] = a[i]; i++; j++ }
        }
    }
    return out.copyOf(n)
}

private fun lookup(few: IntArray, many: IntArray): IntArray {
    val out = IntArray(few.size)
    var n = 0
    var from = 0
    for (x in few) {
        val i = java.util.Arrays.binarySearch(many, from, many.size, x)
        if (i >= 0) {
            out[n++] = x
            from = i + 1
        } else {
            from = -i - 1
            if (from >= many.size) break
        }
    }
    return out.copyOf(n)
}
