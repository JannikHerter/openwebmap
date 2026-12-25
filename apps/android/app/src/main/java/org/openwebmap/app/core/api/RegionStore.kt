package org.openwebmap.app.core.api

import org.openwebmap.app.core.geo.BUILT_IN_REGION
import org.openwebmap.app.core.geo.parseMapDate
import org.openwebmap.app.core.geo.parseRegion
import org.openwebmap.app.core.geo.setServedRegion

/**
 * Keeps `servedRegion` at what the server says (web: apps/web/src/lib/servedRegion.ts). The app
 * starts with what this server said last time and asks again once a map is there: the first map
 * never waits for it. `load` and `save` keep the last answer, with its server.
 */
class RegionStore(private val http: Http, private val load: () -> String?, private val save: (String?) -> Unit) {
    private var asked: String? = null

    /** Whose region is in use. */
    private var server: String? = null

    init {
        use(http.serverUrl)
    }

    private fun use(url: String) {
        if (url == server) return
        server = url
        val (from, text) = load()?.split('\n', limit = 2)?.takeIf { it.size == 2 } ?: listOf("", "")
        apply(text.takeIf { from == url })
    }

    private fun apply(text: String?) {
        val region = text?.let(::parseRegion)
        setServedRegion(region ?: BUILT_IN_REGION, if (region != null) parseMapDate(text) else null)
    }

    /** Asks the server, once per start of the app. Without an answer, what is known stays. */
    suspend fun refresh() {
        val url = http.serverUrl
        use(url)
        if (url == asked) return
        val res = try {
            http.getFromServer("/tiles/region.json", emptyList(), url)
        } catch (_: ApiException) {
            null
        }
        // no file yet (204, or an older server's 404): the values of this build
        val none = res?.status == 204 || res?.status == 404
        if (http.serverUrl != url) return
        // (not the region: a login page, say)
        val region = if (none) null else res?.takeIf { it.ok }?.let { parseRegion(it.body) } ?: return
        asked = url
        save(region?.let { "$url\n${res.body}" })
        apply(res?.body.takeIf { region != null })
    }
}
