package org.openwebmap.app.core.api

/**
 * Keep just the current gateway's cache. Each call holds on to the same entry across a
 * suspension, so a late reply can never write into the next gateway's cache. Only selecting
 * the entry needs this lock: requests for different areas can still run together.
 */
internal class ServerCache<T>(private val http: Http, private val create: () -> T) {
    class Entry<T>(val server: String, val values: T)

    private var active: Entry<T>? = null

    @Synchronized
    fun current(): Entry<T> {
        val server = http.serverUrl
        return active?.takeIf { it.server == server } ?: Entry(server, create()).also { active = it }
    }
}
