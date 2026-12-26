package org.openwebmap.app.map

import com.sun.net.httpserver.HttpServer
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Request
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.offline.CYCLEWAYS
import org.openwebmap.app.core.offline.PISTES
import org.openwebmap.app.data.mapHttpClient
import java.io.IOException
import java.net.InetSocketAddress
import java.util.concurrent.Executors

/** The builds of the server's tile archives, so the map never mixes two (0.5.0's empty map). */
class ArchiveVersionsTest {
    private class MemoryStore(val saved: MutableMap<String, String> = mutableMapOf()) : ArchiveVersions.Store {
        override fun load() = saved.toMap()
        override fun save(archive: String, value: String) {
            saved[archive] = value
        }
    }

    private var tokens = 0
    private fun versions(store: MemoryStore = MemoryStore()) = ArchiveVersions(store) { "t${++tokens}" }

    private val basemap = "https://openwebmap.org/tiles/basemap.pmtiles"
    private fun url(token: String) = "$basemap?v=$token".toHttpUrl()

    @Test
    fun `an archive keeps its token while its build stays the same`() {
        val v = versions()
        val token = v.token(basemap)
        assertTrue(v.accepts(url(token), token, "\"a\""))
        assertTrue(v.accepts(url(token), token, "\"a\""))
        assertEquals(token, v.token(basemap))
        assertEquals(0, v.generation)
    }

    @Test
    fun `a new build gets a new token, and its first answer under the old one is refused`() {
        val v = versions()
        var changes = 0
        v.onChange { changes++ }
        val old = v.token(basemap)
        assertTrue(v.accepts(url(old), old, "\"a\""))

        assertFalse(v.accepts(url(old), old, "\"b\""))
        val new = v.token(basemap)
        assertNotEquals(old, new)
        assertEquals(1, changes)
        assertEquals(1, v.generation)
        // the style still being replaced: nothing of the new build under the old token
        assertFalse(v.accepts(url(old), old, "\"b\""))
        assertEquals(1, changes)
        // the new style
        assertTrue(v.accepts(url(new), new, "\"b\""))
    }

    @Test
    fun `answers without an ETag are taken as they are`() {
        val v = versions()
        val token = v.token(basemap)
        assertTrue(v.accepts(url(token), token, null))
        assertTrue(v.accepts(url(token), token, "\"a\""))
        assertTrue(v.accepts(url(token), token, null))
    }

    @Test
    fun `the builds are remembered across starts, per archive and server`() {
        val store = MemoryStore()
        val first = versions(store)
        val token = first.token(basemap)
        assertTrue(first.accepts(url(token), token, "\"a\""))
        val terrain = first.token("https://openwebmap.org/tiles/terrain.pmtiles")
        val other = first.token("https://maps.example.org/tiles/basemap.pmtiles")
        assertEquals(3, setOf(token, terrain, other).size)

        val again = versions(store)
        assertEquals(token, again.token(basemap))
        assertEquals(terrain, again.token("https://openwebmap.org/tiles/terrain.pmtiles"))
        // the build it stands for came along: another one is noticed
        assertFalse(again.accepts(url(token), token, "\"b\""))
    }

    @Test
    fun `the style's archives get the tokens, a region's file doesn't`() {
        val json = """{"a":{"url":"pmtiles://https://openwebmap.org/tiles/basemap.pmtiles"},""" +
            """"b":{"url":"pmtiles://https://openwebmap.org/tiles/terrain.pmtiles"},""" +
            """"c":{"url":"pmtiles://file:///data/offline/bw.pmtiles"}}"""
        val out = withArchiveTokens(json) { url -> url.substringAfterLast('/').substringBefore('.') }
        assertEquals(
            """{"a":{"url":"pmtiles://https://openwebmap.org/tiles/basemap.pmtiles?v=basemap"},""" +
                """"b":{"url":"pmtiles://https://openwebmap.org/tiles/terrain.pmtiles?v=terrain"},""" +
                """"c":{"url":"pmtiles://file:///data/offline/bw.pmtiles"}}""",
            out,
        )
    }

    // ---- the map's HTTP client against a server whose archive is replaced --------------------

    private val pool = Executors.newCachedThreadPool()
    private var server: HttpServer? = null

    @After
    fun stop() {
        server?.stop(0)
        pool.shutdownNow()
    }

    @Test
    fun `a missing or unusable shield archive switches only its server to local shields once`() {
        val http = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            executor = pool
            createContext("/") { exchange ->
                exchange.use {
                    val code = when {
                        it.requestURI.path.startsWith("/old/") -> 404
                        it.requestURI.path.startsWith("/no-ranges/") -> 200
                        it.requestURI.path.startsWith("/busy/") -> 503
                        else -> 206
                    }
                    if (code == 206) it.responseHeaders.add("Content-Range", "bytes 0-9/100")
                    it.sendResponseHeaders(code, 10)
                    val content = if (it.requestURI.path.startsWith("/new/")) "PMTiles\u0003ab" else "<!doctype "
                    it.responseBody.write(content.toByteArray())
                }
            }
            start()
        }
        server = http
        val origin = "http://127.0.0.1:${http.address.port}"
        val v = versions()
        var changes = 0
        v.onChange { changes++ }
        val client = mapHttpClient({ origin }, v)
        fun get(prefix: String) {
            val url = "$origin/$prefix/tiles/shields.pmtiles"
            val request = Request.Builder().url("$url?v=${v.token(url)}").header("Range", "bytes=0-9").build()
            client.newCall(request).execute().use { assertEquals("PMTiles\u0003ab", it.body!!.string()) }
        }

        assertFalse(v.useLocalShields("$origin/old"))
        repeat(2) { assertThrows(IOException::class.java) { get("old") } }
        assertTrue(v.useLocalShields("$origin/old"))
        assertEquals(1, changes)
        assertThrows(IOException::class.java) { get("no-ranges") }
        assertTrue(v.useLocalShields("$origin/no-ranges"))
        assertThrows(IOException::class.java) { get("app-shell") }
        assertTrue(v.useLocalShields("$origin/app-shell"))
        // Without a header there are no shields anywhere, even for a temporary outage.
        assertThrows(IOException::class.java) { get("busy") }
        assertTrue(v.useLocalShields("$origin/busy"))
        get("new")
        assertFalse(v.useLocalShields("$origin/new"))
        assertEquals(4, changes)
        assertEquals(0, v.generation)
    }

    @Test
    fun `a server without the pistes is told apart from one that fails`() {
        var code = 503
        val http = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            executor = pool
            createContext("/") { exchange -> exchange.use { it.sendResponseHeaders(code, -1) } }
            start()
        }
        server = http
        val origin = "http://127.0.0.1:${http.address.port}"
        val v = versions()
        var changes = 0
        v.onChange { changes++ }
        val client = mapHttpClient({ origin }, v)
        fun get(path: String) {
            val url = "$origin$path"
            val request = Request.Builder().url("$url?v=${v.token(url)}").header("Range", "bytes=0-9").build()
            client.newCall(request).execute().use { assertEquals(code, it.code) }
        }
        val path = ArchiveVersions.themePath(PISTES)
        get(path)
        assertFalse(v.isMissing(origin, path))
        code = 404
        get("/tiles/overlays.pmtiles")
        assertEquals(0, changes)
        repeat(2) { get(path) }
        assertTrue(v.isMissing(origin, path))
        assertFalse(v.isMissing("$origin/other", path))
        assertFalse(v.isMissing(origin, ArchiveVersions.themePath(CYCLEWAYS)))
        assertEquals(1, changes)
    }

    @Test
    fun `tile errors with their own ETag do not reload either map`() {
        val http = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            executor = pool
            createContext("/tiles/") { exchange ->
                exchange.use {
                    val range = it.requestHeaders.getFirst("Range").removePrefix("bytes=")
                    val code = when (range) {
                        "10-19" -> 408
                        "20-29" -> 429
                        "30-39" -> 503
                        "50-59" -> 404
                        "60-69", "70-79" -> 416
                        else -> 206
                    }
                    if (code == 206) it.responseHeaders.add("Content-Range", "bytes $range/100")
                    else if (range == "60-69") it.responseHeaders.add("Content-Range", "bytes */100")
                    else it.responseHeaders.add("Retry-After", "30")
                    it.responseHeaders.add("ETag", if (code == 206) "\"build-1\"" else "\"error\"")
                    val body = if (code == 206) "PMTiles\u0003ab" else "error"
                    it.sendResponseHeaders(code, body.length.toLong())
                    it.responseBody.write(body.toByteArray())
                }
            }
            start()
        }
        server = http
        val origin = "http://127.0.0.1:${http.address.port}"
        val v = versions()
        val client = mapHttpClient({ origin }, v)
        for (archive in listOf("basemap", "overlays", "shields")) {
            val url = "$origin/tiles/$archive.pmtiles"
            val token = v.token(url)
            fun get(start: Int): Int {
                val request = Request.Builder().url("$url?v=$token").header("Range", "bytes=$start-${start + 9}").build()
                return client.newCall(request).execute().use { it.code }
            }
            assertEquals(206, get(0))
            assertEquals(408, get(10))
            assertEquals(429, get(20))
            assertEquals(503, get(30))
            assertEquals(206, get(40))
            if (archive != "shields") {
                assertEquals(416, get(60)) // within the reported length
                assertEquals(416, get(70)) // no Content-Range
            }
            assertFalse(v.useLocalShields(origin))
            // Only a missing shield archive switches to the local fallback.
            if (archive == "shields") {
                assertThrows(IOException::class.java) { get(50) }
                assertTrue(v.useLocalShields(origin))
            } else assertEquals(404, get(50))
            assertEquals(token, v.token(url))
            assertEquals(0, v.generation)
        }
    }

    @Test
    fun `a stale directory reading past a smaller archive switches builds only once`() {
        val http = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            executor = pool
            createContext("/tiles/") { exchange ->
                exchange.use {
                    if (it.requestHeaders.getFirst("Range") == "bytes=900-909") {
                        it.responseHeaders.add("Content-Range", "bytes */800")
                        it.responseHeaders.add("ETag", "\"smaller\"")
                        it.sendResponseHeaders(416, -1)
                    } else {
                        it.responseHeaders.add("Content-Range", "bytes 0-9/800")
                        it.responseHeaders.add("ETag", "\"smaller\"")
                        it.sendResponseHeaders(206, 10)
                        it.responseBody.write("PMTiles\u0003ab".toByteArray())
                    }
                }
            }
            start()
        }
        server = http
        val origin = "http://127.0.0.1:${http.address.port}"
        for (archive in listOf("basemap", "shields")) {
            val v = versions()
            val client = mapHttpClient({ origin }, v)
            val url = "$origin/tiles/$archive.pmtiles"
            val old = v.token(url)
            assertTrue(v.accepts("$url?v=$old".toHttpUrl(), old, "\"larger\""))
            fun get(token: String, start: Int): Int {
                val request = Request.Builder().url("$url?v=$token").header("Range", "bytes=$start-${start + 9}").build()
                return client.newCall(request).execute().use { it.code }
            }
            repeat(2) { assertThrows(IOException::class.java) { get(old, 900) } }
            assertNotEquals(old, v.token(url))
            assertEquals(206, get(v.token(url), 0))
            assertEquals(1, v.generation)
            assertFalse(v.useLocalShields(origin))
        }
    }

    @Test
    fun `the map's client refuses a range of a replaced archive, and takes it under the new token`() {
        var file = ByteArray(1000) { 1 }
        var etag = "\"build-1\""
        val http = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            executor = pool
            createContext("/tiles/basemap.pmtiles") { exchange ->
                exchange.use {
                    it.responseHeaders.add("ETag", etag)
                    it.responseHeaders.add("Content-Range", "bytes 0-9/${file.size}")
                    it.sendResponseHeaders(206, 10)
                    it.responseBody.write(file, 0, 10)
                }
            }
            start()
        }
        server = http
        val origin = "http://127.0.0.1:${http.address.port}"
        val v = versions()
        var changed = 0
        v.onChange { changed++ }
        val client = mapHttpClient({ origin }, v)
        fun get(token: String) = client.newCall(
            Request.Builder().url("$origin/tiles/basemap.pmtiles?v=$token").header("Range", "bytes=0-9").build(),
        ).execute().use { it.body!!.bytes() }

        val old = v.token("$origin/tiles/basemap.pmtiles")
        assertArrayEquals(ByteArray(10) { 1 }, get(old))

        // the data update
        file = ByteArray(1000) { 2 }
        etag = "\"build-2\""
        // (a range of the new build under the old token)
        assertThrows(IOException::class.java) { get(old) }
        assertEquals(1, changed)
        val new = v.token("$origin/tiles/basemap.pmtiles")
        assertArrayEquals(ByteArray(10) { 2 }, get(new))
        // requests without a token (the contour lines' own reader) aren't the map's business
        assertArrayEquals(
            ByteArray(10) { 2 },
            client.newCall(Request.Builder().url("$origin/tiles/basemap.pmtiles").header("Range", "bytes=0-9").build())
                .execute().use { it.body!!.bytes() },
        )
    }
}
