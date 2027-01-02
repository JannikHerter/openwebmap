package org.openwebmap.app.data

import android.util.Log
import org.openwebmap.app.core.api.PlaceDescription
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.search.OfflineSearch
import org.openwebmap.app.core.offline.search.RegionIndex
import org.openwebmap.app.core.offline.search.SearchEngines
import org.openwebmap.app.core.offline.search.UnsupportedIndexException
import org.openwebmap.app.core.offline.search.WikiText
import org.openwebmap.app.core.offline.search.wikiInCell
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/**
 * The search indexes of the regions on the phone, opened when first searched and kept open
 * while their region is there (opening one reads its records into memory: ~20 MB and a second
 * for a large region). A region removed or replaced: its index is closed once no search uses it
 * any more (each search holds the indexes it searches until it is done).
 */
class OfflineSearchRegions(
    private val installed: () -> List<OfflineRegion>,
    private val fileOf: (OfflineRegion) -> File,
    private val nowMs: () -> Long = System::currentTimeMillis,
    /** A region's index is damaged: the store drops it, and "Update" downloads it again. */
    private val onDamaged: (OfflineRegion) -> Unit = {},
) : SearchEngines {
    private class Open(val region: OfflineRegion, val db: OfflineSearchDb, val engine: OfflineSearch) {
        /** Searches using it now. */
        var users = 0

        /** Its region is gone: closed when the last search using it is done. */
        var retired = false
    }

    /** By file path. */
    private val open = HashMap<String, Open>()

    /**
     * Files that could not be opened (damaged, or no memory for them then), with their size and
     * time then and when it was: tried again once the file changed or a while later, not on
     * every keystroke.
     */
    private class Failed(val length: Long, val modified: Long, val atMs: Long)

    private val broken = ConcurrentHashMap<String, Failed>()

    /**
     * The regions with a search index this app reads, less those whose index failed to open
     * a moment ago (until it is tried again). Without touching the storage (it is asked on every
     * keystroke, on the main thread): the list of regions on the phone was checked against the
     * files when it was read.
     */
    fun available(): List<OfflineRegion> = installed().filter(::canSearch)

    fun hasIndex(): Boolean = installed().any(::canSearch)

    private fun canSearch(region: OfflineRegion): Boolean =
        region.searchReadable && broken[fileOf(region).path].let { it == null || nowMs() - it.atMs >= RETRY_MS }

    /** Closes the indexes of regions that are gone or were replaced (their storage comes back). */
    @Synchronized
    fun closeGone() {
        val wanted = installed().filter { it.searchReadable }.map { fileOf(it).path }.toSet()
        for (path in open.keys - wanted) {
            val o = open.remove(path) ?: continue
            o.retired = true
            if (o.users == 0) runCatching { o.db.close() }
        }
        broken.keys.retainAll(wanted)
    }

    /**
     * Opens what is to be searched and isn't open yet; the open ones of the regions on the phone
     * (of those `wanted`).
     */
    @Synchronized
    private fun openAll(wanted: (OfflineRegion) -> Boolean): List<Open> {
        closeGone()
        val out = ArrayList<Open>()
        for (region in installed().filter { it.searchReadable && wanted(it) }) {
            val file = fileOf(region)
            val path = file.path
            open[path]?.let {
                out += it
                continue
            }
            broken[path]?.let { f ->
                val unchanged = file.length() == f.length && file.lastModified() == f.modified
                if (unchanged && nowMs() - f.atMs < RETRY_MS) continue
            }
            try {
                val db = OfflineSearchDb(file)
                val engine = try {
                    OfflineSearch(RegionIndex(db))
                } catch (e: Throwable) {
                    db.close()
                    throw e
                }
                broken.remove(path)
                out += Open(region, db, engine).also { open[path] = it }
            } catch (e: UnsupportedIndexException) {
                broken[path] = Failed(file.length(), file.lastModified(), nowMs())
                Log.w("OpenWebMap", "search index of another format: $path", e)
            } catch (e: Exception) {
                broken[path] = Failed(file.length(), file.lastModified(), nowMs())
                Log.w("OpenWebMap", "search index can't be opened: $path", e)
                if (damaged(e)) onDamaged(region)
            } catch (e: OutOfMemoryError) {
                broken[path] = Failed(file.length(), file.lastModified(), nowMs())
                Log.w("OpenWebMap", "no memory to open the search index: $path", e)
            }
        }
        out.forEach { it.users++ }
        return out
    }

    @Synchronized
    private fun release(leased: List<Open>) {
        for (o in leased) {
            o.users--
            if (o.retired && o.users == 0) runCatching { o.db.close() }
        }
    }

    /**
     * A search in `engine` failed. Damage (SQLite says so, a block doesn't inflate, a value its
     * format doesn't allow): it is closed once no search uses it, and the store drops it. Anything
     * else (a bug of ours) leaves it, and this one search goes without it.
     */
    override fun failed(engine: OfflineSearch, e: Throwable) {
        Log.w("OpenWebMap", "search in a region failed", e)
        if (!damaged(e)) return
        val gone = synchronized(this) {
            val (path, o) = open.entries.firstOrNull { it.value.engine === engine }?.toPair() ?: return
            open.remove(path)
            o.retired = true
            val file = fileOf(o.region)
            broken[path] = Failed(file.length(), file.lastModified(), nowMs())
            o.region
        }
        onDamaged(gone)
    }

    private fun damaged(e: Throwable): Boolean =
        e is android.database.sqlite.SQLiteDatabaseCorruptException ||
            e is java.util.zip.DataFormatException ||
            e is org.openwebmap.app.core.offline.search.DamagedIndexException ||
            (e.cause?.let(::damaged) ?: false)

    private inline fun <T> leased(noinline wanted: (OfflineRegion) -> Boolean = { true }, block: (List<Open>) -> T): T {
        val opens = openAll(wanted)
        try {
            return block(opens)
        } finally {
            release(opens)
        }
    }

    /** Runs `block` with the engines of all regions with an index; none is closed meanwhile. */
    override fun <T> use(block: (List<OfflineSearch>) -> T): T = leased { opens -> block(opens.map { it.engine }) }

    /** Opens the indexes now (when the app goes offline: not on the first keystroke). */
    fun warmUp() = use { }

    // The index names an object as the server does: "W25074919" (Place says "way").
    private fun Place.indexId(): String? {
        val type = when (osmType) {
            "node" -> 'N'
            "way" -> 'W'
            "relation" -> 'R'
            else -> return null
        }
        return osmId?.let { "$type$it" }
    }

    internal data class Preview(val region: OfflineRegion, val description: PlaceDescription)

    /**
     * While online, only preview the requested language and the exact object with
     * the same article tags. A temporary read never opens or retires a search
     * engine, even if a region is being replaced or its file can't be read.
     */
    internal fun preview(place: Place, language: String): Preview? {
        val id = place.indexId() ?: return null
        val tags = place.tags.filter { (k, v) -> (k == "wikipedia" || k == "wikidata") && v.isNotBlank() }
        if (tags.isEmpty()) return null
        return available().filter { it.contains(place.lngLat) }.firstNotNullOfOrNull { region ->
            val text = runCatching {
                OfflineSearchDb(fileOf(region)).use { db ->
                    db.wikiInCell(place.lngLat.lon, place.lngLat.lat) { doc ->
                        doc.o == id && tags.all { (key, value) -> doc.x[key] == value }
                    }[language]
                }
            }.getOrNull()
            text?.takeIf { it.text.isNotBlank() && it.title.isNotBlank() && installed().any { r -> r.id == region.id } }
                ?.let { Preview(region, it.description(language)) }
        }
    }

    /**
     * The short Wikipedia text of a place from the indexes of the regions it is in (the place
     * card without a connection): by its OSM object near its position; in the UI language, else
     * English, else the country's (the card names a language that isn't the UI's).
     */
    fun description(place: Place, language: String): PlaceDescription? {
        val id = place.indexId() ?: return null
        // only the regions it is in: opening another's index costs its memory
        return leased({ it.contains(place.lngLat) }) { opens ->
            opens.firstNotNullOfOrNull { o ->
                // a damaged region: reported (dropped if it is damage), the next one asked
                val texts = try {
                    val doc = o.engine.findOsm(id, place.lngLat.lon, place.lngLat.lat) ?: return@firstNotNullOfOrNull null
                    o.engine.index.wiki(doc)
                } catch (e: Exception) {
                    failed(o.engine, e)
                    return@firstNotNullOfOrNull null
                }
                // close to the server's textLanguages() (UI, English, then the tag's): an index
                // has only the country's languages and English
                val lang = listOf(language, "en").firstOrNull { it in texts } ?: texts.keys.firstOrNull() ?: return@firstNotNullOfOrNull null
                texts[lang]?.description(lang)
            }
        }
    }

    private fun WikiText.description(lang: String) = PlaceDescription(
        text = text,
        source = "Wikipedia",
        url = "https://$lang.wikipedia.org/wiki/" + java.net.URLEncoder.encode(title.replace(' ', '_'), "UTF-8").replace("+", "%20"),
        license = "CC BY-SA 4.0",
        lang = lang,
    )

    private companion object {
        /** When an index that failed to open is tried again (unchanged). */
        const val RETRY_MS = 60_000L
    }
}
