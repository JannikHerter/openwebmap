package org.openwebmap.app.map

import android.content.Context
import androidx.core.content.edit
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Which build of each tile archive on the server (`/tiles/basemap.pmtiles` …) the map reads, so
 * that MapLibre never mixes two builds of one archive.
 *
 * MapLibre Native caches each byte range of a `pmtiles://` archive under the archive's URL. It
 * hands out an expired entry first and asks the server only afterwards (unless the server said
 * `must-revalidate`), and its PMTiles reader keeps the first header it got until the app ends.
 * After the server replaced an archive (a data update), the map read the new file with the old
 * one's header and directories: tiles of garbage ("unknown pbf field type"), an empty map until
 * the next start (0.5.0 after the update of 2026-12-11).
 *
 * So the style names the build in each archive's URL, `basemap.pmtiles?v=<token>` (the server
 * ignores the query): each build has cache entries of its own. Successful replies, 304s and
 * byte ranges past the end of a smaller file pass [accepts] (`mapHttpClient`). A different
 * ETag on one of them means a new build.
 * That answer is refused, so it never lands among the old build's entries; the archive gets a
 * new token and the maps load their style again ([onChange]). The web app checks the ETag in its
 * own range reader (apps/web/src/map/pmtiles.ts, `RangeSource`).
 */
class ArchiveVersions(private val store: Store, private val newToken: () -> String = ::randomToken) {
    /** Where the builds are kept: archive URL → "<token> <etag>". */
    interface Store {
        fun load(): Map<String, String>
        fun save(archive: String, value: String)
    }

    private data class Build(val token: String, val etag: String?)

    private val builds: HashMap<String, Build> by lazy {
        HashMap<String, Build>().also { map ->
            for ((archive, value) in store.load()) {
                val token = value.substringBefore(' ')
                if (token.isNotEmpty()) map[archive] = Build(token, value.substringAfter(' ', "").ifEmpty { null })
            }
        }
    }
    private val listeners = CopyOnWriteArrayList<() -> Unit>()
    private val missingShields = HashSet<String>()

    /**
     * The web map's shield archive came after the basemap. Try it without waiting for a
     * separate probe. If this server cannot supply it, both maps use their local expressions
     * for the rest of the process. A change of server (including a path prefix) is independent.
     */
    internal fun useLocalShields(serverUrl: String): Boolean = synchronized(this) {
        missingShields.isNotEmpty() && archiveKey(serverUrl + SHIELDS_PATH) in missingShields
    }

    internal fun shieldsUnavailable(url: HttpUrl) {
        if (synchronized(this) { missingShields.add(archiveKey(url)) }) {
            for (listener in listeners) listener()
        }
    }

    private val missing = HashSet<String>()

    /**
     * Whether the server has said that it has no such archive (`path`: "/tiles/pistes.pmtiles"),
     * as one from before that map layer. For the rest of the process, as with the shields.
     */
    internal fun isMissing(serverUrl: String, path: String): Boolean = synchronized(this) {
        missing.isNotEmpty() && archiveKey(serverUrl + path) in missing
    }

    internal fun onMissing(url: HttpUrl) {
        if (synchronized(this) { missing.add(archiveKey(url)) }) {
            for (listener in listeners) listener()
        }
    }

    /** Counts the builds that replaced another one: part of a map's style key. */
    @Volatile var generation = 0
        private set

    /** The token for an archive's URL in the style ("https://openwebmap.org/tiles/basemap.pmtiles"). */
    fun token(archive: String): String {
        val key = archiveKey(archive)
        synchronized(this) {
            builds[key]?.let { return it.token }
            val build = Build(newToken(), null)
            remember(key, build)
            return build.token
        }
    }

    /**
     * Whether an answer may be used: `token` is the URL's, `etag` the answer's (null: the server
     * sends none, nothing to compare). False for another build than the token's.
     */
    fun accepts(url: HttpUrl, token: String, etag: String?): Boolean {
        if (etag.isNullOrEmpty()) return true
        val key = archiveKey(url)
        synchronized(this) {
            val build = builds[key]
            when {
                // (the app's data was cleared, but not the map's cache: start from this answer)
                build == null -> { remember(key, Build(token, etag)); return true }
                // a style that is being replaced: nothing new under its token
                build.token != token -> return false
                build.etag == null -> { remember(key, build.copy(etag = etag)); return true }
                build.etag == etag -> return true
                // a new build: a token of its own
                else -> { remember(key, Build(newToken(), etag)); generation++ }
            }
        }
        for (listener in listeners) listener()
        return false
    }

    /** Called (on an HTTP thread) when an archive has a new build. */
    fun onChange(listener: () -> Unit) = listeners.add(listener)

    fun removeListener(listener: () -> Unit) = listeners.remove(listener)

    private fun remember(key: String, build: Build) {
        builds[key] = build
        store.save(key, "${build.token} ${build.etag.orEmpty()}")
    }

    companion object {
        internal const val SHIELDS_PATH = "/tiles/shields.pmtiles"
        /** The archive of a map layer with tiles of its own ([org.openwebmap.app.core.offline.THEMES]). */
        internal fun themePath(theme: String) = "/tiles/$theme.pmtiles"

        /** The archive's URL without its query: one entry per archive and server. */
        fun archiveKey(url: HttpUrl): String = url.newBuilder().query(null).fragment(null).build().toString()

        fun archiveKey(url: String): String = url.toHttpUrlOrNull()?.let(::archiveKey) ?: url

        private fun randomToken() = UUID.randomUUID().toString().take(8)

        fun of(context: Context): ArchiveVersions {
            val prefs = context.getSharedPreferences("map-archives", Context.MODE_PRIVATE)
            return ArchiveVersions(object : Store {
                override fun load(): Map<String, String> = prefs.all.mapNotNull { (k, v) -> (v as? String)?.let { k to it } }.toMap()
                override fun save(archive: String, value: String) = prefs.edit { putString(archive, value) }
            })
        }
    }
}
