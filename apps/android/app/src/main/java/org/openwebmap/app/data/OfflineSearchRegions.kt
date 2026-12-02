package org.openwebmap.app.data

import android.util.Log
import org.openwebmap.app.core.api.PlaceDescription
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.search.OfflineSearch
import org.openwebmap.app.core.offline.search.RegionIndex
import org.openwebmap.app.core.offline.search.UnsupportedIndexException
import java.io.File

/**
 * The search indexes of the regions on the phone, opened when first searched and kept open
 * while their region is there (opening one reads its records into memory: ~20 MB and a second
 * for a large region). A region removed or replaced: its index is closed.
 */
class OfflineSearchRegions(
    private val installed: () -> List<OfflineRegion>,
    private val fileOf: (OfflineRegion) -> File,
) {
    private class Open(val file: File, val db: OfflineSearchDb, val engine: OfflineSearch)

    private val open = HashMap<String, Open>()

    /** Files that could not be opened (damaged): not tried again on every keystroke. */
    private val broken = HashSet<String>()

    /** The regions with a search index this app reads. */
    fun available(): List<OfflineRegion> = installed().filter { it.searchReadable && fileOf(it).isFile }

    /** Closes the indexes of regions that are gone or were replaced (their storage comes back). */
    @Synchronized
    fun closeGone() {
        val wanted = available().map { fileOf(it).path }.toSet()
        for (path in open.keys - wanted) open.remove(path)?.let { runCatching { it.db.close() } }
    }

    /** The engines of all regions with an index, opening what isn't open yet. */
    @Synchronized
    fun engines(): List<OfflineSearch> {
        closeGone()
        val wanted = available().associateBy { fileOf(it).path }
        for ((path, _) in wanted) {
            if (path in open || path in broken) continue
            val file = File(path)
            try {
                val db = OfflineSearchDb(file)
                val engine = try {
                    OfflineSearch(RegionIndex(db))
                } catch (e: Exception) {
                    db.close()
                    throw e
                }
                open[path] = Open(file, db, engine)
            } catch (e: UnsupportedIndexException) {
                broken += path
                Log.w("OpenWebMap", "search index of another format: $path", e)
            } catch (e: Exception) {
                broken += path
                Log.w("OpenWebMap", "search index can't be opened: $path", e)
            }
        }
        return wanted.keys.mapNotNull { open[it]?.engine }
    }

    /**
     * The short Wikipedia text of a place from the regions' indexes (the place card without a
     * connection): by its OSM object near its position; in the UI language, else English, else
     * the country's.
     */
    fun description(place: Place, language: String): PlaceDescription? {
        // the index names an object as the server does: "W25074919" (Place says "way")
        val type = place.osmType?.firstOrNull()?.uppercaseChar()?.takeIf { it in "NWR" } ?: return null
        val id = place.osmId ?: return null
        for (engine in engines()) {
            val doc = engine.findOsm("$type$id", place.lngLat.lon, place.lngLat.lat) ?: continue
            val texts = engine.index.wiki(doc)
            val lang = listOf(language, "en").firstOrNull { it in texts } ?: texts.keys.firstOrNull() ?: continue
            val text = texts[lang] ?: continue
            return PlaceDescription(
                text = text.text,
                source = "Wikipedia",
                url = "https://$lang.wikipedia.org/wiki/" + java.net.URLEncoder.encode(text.title.replace(' ', '_'), "UTF-8").replace("+", "%20"),
                license = "CC BY-SA 4.0",
            )
        }
        return null
    }

    /** Whether some region's index covers this point. */
    fun covers(at: LngLat): Boolean = available().any { it.contains(at) }
}
