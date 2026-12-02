package org.openwebmap.app.core.offline

import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.offline.search.GeocoderAnswer
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok

/** When search asks the server, and when the phone's regions answer (ADR 0014). */
class SearchHttpTest {
    private val http = FakeHttp()
    private val asked = ArrayList<String>()
    private var hasIndex = true
    private var offlineFirst = false
    private var now = 1_000_000L
    private var serverUrl = "http://one"
    private val search = SearchHttp(
        http,
        engine = { path, query ->
            asked += "$path?" + query.joinToString("&") { "${it.first}=${it.second}" }
            GeocoderAnswer(200, PHONE)
        },
        hasIndex = { hasIndex },
        offlineFirst = { offlineFirst },
        nowMs = { now },
        serverOf = { serverUrl },
    )
    private val q = listOf("q" to "Stiftskirche", "limit" to "5")

    private suspend fun answer(path: String = "/api/search/api") = search.get(path, q)

    @Test
    fun `with a connection the server answers, a refusal included`() = runTest {
        http.on("/api/search/api") { ok(SERVER) }
        assertEquals(SERVER, answer().body)
        assertFalse(answer().local)
        // the geocoder refuses a request: the phone would too
        http.on("/api/search/api") { HttpResponse(400, """{"message":"q parameter is required"}""") }
        assertEquals(400, answer().status)
        assertEquals(emptyList<String>(), asked)
        assertFalse(search.answersOnPhone())
    }

    @Test
    fun `no connection, a gateway error, a login page or a proxy's no - the phone answers, and first for a minute`() = runTest {
        val noAnswers = listOf<suspend () -> HttpResponse>(
            { throw ApiException("no connection") },
            { HttpResponse(502, "") },
            { ok("<html>Please log in</html>") },
            { ok("{}") },
            { ok("""{"features":"none"}""") },
            { HttpResponse(403, """{"message":"blocked"}""") },
            { HttpResponse(429, """{"message":"slow down"}""") },
        )
        for (no in noAnswers) {
            http.on("/api/search/api") { no() }
            val first = answer()
            assertEquals(PHONE, first.body)
            assertTrue(first.local)
            assertTrue(search.answersOnPhone())
            // the server answers again, but the phone goes first until the minute is over
            http.on("/api/search/api") { ok(SERVER) }
            val before = http.to("/api/search/api").size
            assertEquals(PHONE, answer().body)
            assertEquals(before, http.to("/api/search/api").size)
            now += SearchHttp.SERVER_DOWN_MS + 1
            assertFalse(search.answersOnPhone())
            assertEquals(SERVER, answer().body)
        }
        // the same path the phone was asked, without the gateway's prefix
        assertEquals("/api?q=Stiftskirche&limit=5", asked.first())
    }

    @Test
    fun `a server that takes too long is no answer`() = runTest {
        http.on("/api/search/reverse") {
            delay(SearchHttp.PATIENCE_MS + 1000)
            ok(SERVER)
        }
        assertEquals(PHONE, answer("/api/search/reverse").body)
        assertEquals("/reverse?q=Stiftskirche&limit=5", asked.single())
    }

    @Test
    fun `offline mode asks nobody but the phone`() = runTest {
        offlineFirst = true
        assertTrue(search.answersOnPhone())
        assertEquals(PHONE, answer().body)
        assertEquals(emptyList<Any>(), http.requests)
    }

    @Test
    fun `without a downloaded index everything goes to the server as before`() = runTest {
        hasIndex = false
        offlineFirst = true
        http.on("/api/search/api") { throw ApiException("no connection") }
        try {
            answer()
            error("no exception")
        } catch (_: ApiException) {
        }
        assertFalse(search.answersOnPhone())
        assertEquals(emptyList<String>(), asked)
    }

    @Test
    fun `only search goes to the phone, and a server that failed says nothing of the next one`() = runTest {
        offlineFirst = true
        http.on("/api/search/lookup") { ok("{}") }
        assertEquals("{}", search.get("/api/search/lookup", emptyList()).body)
        offlineFirst = false
        http.on("/api/search/api") { HttpResponse(502, "") }
        assertEquals(PHONE, answer().body)
        serverUrl = "http://two"
        http.on("/api/search/api") { ok(SERVER) }
        assertEquals(SERVER, answer().body)
    }

    @Test
    fun `a search the server can't answer says it came from the phone`() = runTest {
        http.on("/api/search/api") { throw ApiException("no connection") }
        val geocoder = org.openwebmap.app.core.api.Geocoder(search, search::answersOnPhone) { "de" }
        val found = geocoder.find("Hölderlinturm", near = org.openwebmap.app.core.geo.LngLat(9.05, 48.52), zoom = 14.0)
        assertTrue(found.fromPhone)
        // … and the next one too, now asked of the phone first
        assertTrue(geocoder.find("Hölderlinturm", near = org.openwebmap.app.core.geo.LngLat(9.05, 48.52), zoom = 14.0).fromPhone)
    }

    private companion object {
        const val SERVER = """{"type":"FeatureCollection","features":[{"properties":{"name":"from the server"}}]}"""
        const val PHONE = """{"type":"FeatureCollection","features":[]}"""
    }
}
