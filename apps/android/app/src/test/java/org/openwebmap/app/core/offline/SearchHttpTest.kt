package org.openwebmap.app.core.offline

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.Geocoder
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.offline.search.GeocoderAnswer
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.CoroutineContext

/** When search asks the server, and when the phone's regions answer (ADR 0014). */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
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
        phoneContext = Dispatchers.Unconfined,
    )
    private val q = listOf("q" to "Stiftskirche", "limit" to "5")

    private suspend fun answer(path: String = "/api/search/api") = search.get(path, q)

    @Test
    fun `a phone search interrupted is no answer, not a cancellation`() = runTest {
        val interrupted = SearchHttp(
            http,
            engine = { _, _ ->
                Thread.currentThread().interrupt()
                throw InterruptedException()
            },
            hasIndex = { true },
            offlineFirst = { true },
            nowMs = { now },
            serverOf = { serverUrl },
            phoneContext = Dispatchers.Unconfined,
        )
        // (the search shows the error, not a spinner that never ends; the pool thread's flag is
        // cleared too, which the coroutine scheduler also does between its tasks)
        assertEquals(503, interrupted.get("/api/search/api", q).status)
    }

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
    fun `the validated answer belongs to this request, also for a reverse lookup`() = runTest {
        http.on("/api/search/api") { r -> ok(SERVER.replace("from the server", r.param("q").orEmpty())) }
        http.on("/api/search/reverse") { ok(SERVER.replace("from the server", "the pin")) }
        val geocoder = Geocoder(search) { "de" }
        assertEquals("first", geocoder.searchPlaces("first").single().name)
        assertEquals("second", geocoder.searchPlaces("second").single().name)
        assertEquals("the pin", geocoder.reverse(LngLat(9.05, 48.52))?.name)
        assertEquals(3, http.requests.size)
        assertTrue(asked.isEmpty())
    }

    @Test
    fun `no connection, a gateway error, a login page or a proxy's no - the phone answers, and first for a minute`() = runTest {
        val noAnswers = listOf<suspend () -> HttpResponse>(
            { throw ApiException("no connection") },
            { HttpResponse(502, "") },
            { ok("<html>Please log in</html>") },
            { ok("{}") },
            { ok("""{"features":"none"}""") },
            // features the app can't place
            { ok("""{"type":"FeatureCollection","features":[{"properties":{"name":"x"}}]}""") },
            { ok("""{"type":"FeatureCollection","features":[{"geometry":{"coordinates":["9","48"]},"properties":{}}]}""") },
            { ok("""{"type":"FeatureCollection","features":[{"geometry":{"coordinates":[9,48]}}]}""") },
            // a property the app can't read
            { ok("""{"type":"FeatureCollection","features":[{"geometry":{"coordinates":[9,48]},"properties":{"osm_id":{}}}]}""") },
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
        val geocoder = org.openwebmap.app.core.api.Geocoder(search, search::answersOnPhone, search.serverOnly) { "de" }
        val found = geocoder.find("Hölderlinturm", near = org.openwebmap.app.core.geo.LngLat(9.05, 48.52), zoom = 14.0)
        assertTrue(found.fromPhone)
        // … and the next one too, now asked of the phone first
        assertTrue(geocoder.find("Hölderlinturm", near = org.openwebmap.app.core.geo.LngLat(9.05, 48.52), zoom = 14.0).fromPhone)
    }

    @Test
    fun `a search the phone can't answer is no answer, not a crash`() = runTest {
        val broken = SearchHttp(http, engine = { _, _ -> error("damaged file") }, hasIndex = { true }, offlineFirst = { true }, phoneContext = Dispatchers.Unconfined)
        val answer = broken.get("/api/search/api", q)
        assertEquals(503, answer.status)
        assertTrue(answer.local)
    }

    @Test
    fun `a slow answer to an older search doesn't end the minute a newer failed search began`() = runTest {
        http.on("/api/search/api") { r ->
            if (r.param("q") == "slow") {
                delay(3000)
                ok(SERVER)
            } else {
                throw ApiException("no connection")
            }
        }
        val slow = async { search.get("/api/search/api", listOf("q" to "slow")) }
        delay(1000)
        // (the clock stands still: both began in the same millisecond)
        assertEquals(PHONE, search.get("/api/search/api", listOf("q" to "fast")).body)
        assertEquals(SERVER, slow.await().body)
        assertTrue(search.answersOnPhone())
        // an answer to a search begun after the failure does end it
        now += 1000
        http.on("/api/search/api") { ok(SERVER) }
        now += SearchHttp.SERVER_DOWN_MS
        assertEquals(SERVER, answer().body)
        assertFalse(search.answersOnPhone())
    }

    @Test
    fun `a failure of an older search doesn't make the minute of a newer failure longer`() = runTest {
        http.on("/api/search/api") { r ->
            if (r.param("q") == "slow") delay(SearchHttp.PATIENCE_MS + 1000)
            throw ApiException("no connection")
        }
        val slow = async { search.get("/api/search/api", listOf("q" to "slow")) }
        delay(1000)
        val start = now
        assertEquals(PHONE, search.get("/api/search/api", listOf("q" to "fast")).body)
        now += 5000
        assertEquals(PHONE, slow.await().body)
        now = start + SearchHttp.SERVER_DOWN_MS + 1
        assertFalse(search.answersOnPhone())
    }

    @Test
    fun `a slow failure of an older search doesn't start the minute after a newer search was answered`() = runTest {
        http.on("/api/search/api") { r ->
            if (r.param("q") == "slow") {
                delay(SearchHttp.PATIENCE_MS + 1000)
                ok(SERVER)
            } else {
                ok(SERVER)
            }
        }
        val slow = async { search.get("/api/search/api", listOf("q" to "slow")) }
        delay(1000)
        assertEquals(SERVER, search.get("/api/search/api", listOf("q" to "fast")).body)
        // the old one times out: the phone answers it, but the server answers searches
        assertEquals(PHONE, slow.await().body)
        assertFalse(search.answersOnPhone())
    }

    @Test
    fun `the server answers the main query late and fails the others - its answer alone, not mixed with the phone's`() = runTest {
        asked.clear()
        http.on("/api/search/api") { r ->
            if (r.param("location_bias_scale") != null && r.param("lang") != "default") {
                delay(1000)
                ok(SERVER)
            } else {
                throw ApiException("no connection")
            }
        }
        val geocoder = org.openwebmap.app.core.api.Geocoder(search, search::answersOnPhone, search.serverOnly) { "de" }
        val found = geocoder.find("Hölderlinturm", near = org.openwebmap.app.core.geo.LngLat(9.05, 48.52), zoom = 14.0)
        assertFalse(found.fromPhone)
        assertEquals(listOf("from the server"), found.places.map { it.name })
        // the side queries asked only the server: the phone searched nothing, and a side
        // query that failed says nothing of the server
        assertEquals(emptyList<String>(), asked)
        assertFalse(search.answersOnPhone())
    }

    @Test
    fun `the main query fails - the phone's answer, without waiting for the side queries`() = runTest {
        http.on("/api/search/api") { r ->
            if (r.param("location_bias_scale") != null && r.param("lang") != "default") {
                throw ApiException("no connection")
            } else {
                delay(4000)
                ok(SERVER)
            }
        }
        val geocoder = org.openwebmap.app.core.api.Geocoder(search, search::answersOnPhone, search.serverOnly) { "de" }
        val found = geocoder.find("Hölderlinturm", near = org.openwebmap.app.core.geo.LngLat(9.05, 48.52), zoom = 14.0)
        assertTrue(found.fromPhone)
        assertEquals(emptyList<String>(), found.places.map { it.name })
        assertEquals(0L, testScheduler.currentTime)
    }

    @Test
    fun `searches nobody waits for any more do not hold up the one that takes over from the server`() {
        val reading = CountDownLatch(1)
        val release = CountDownLatch(1)
        val heldUp = AtomicBoolean()
        fun phone(offline: Boolean, context: CoroutineContext?, read: () -> Unit): SearchHttp {
            val engine = SearchEngine { _, _ -> read().let { GeocoderAnswer(200, PHONE) } }
            return if (context == null) SearchHttp(http, engine, { true }, { offline }) else SearchHttp(http, engine, { true }, { offline }, phoneContext = context)
        }
        val spare = phone(offline = true, context = SearchHttp.spareThread) {
            reading.countDown()
            // (gives up in the end: a cancelled search still waits for its thread, the test would hang)
            if (!release.await(20, TimeUnit.SECONDS)) heldUp.set(true)
        }
        val normal = phone(offline = false, context = null) {}
        http.on("/api/search/api") { throw ApiException("no connection") }
        runBlocking {
            // a read can't be interrupted: it goes on after its search was cancelled
            val abandoned = List(3) { launch(Dispatchers.IO) { spare.get("/api/search/api", q) } }
            try {
                reading.await()
                abandoned.forEach { it.cancel() }
                assertTrue(normal.get("/api/search/api", q).local)
                assertFalse(heldUp.get())
            } finally {
                release.countDown()
            }
        }
    }

    private companion object {
        const val SERVER = """{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[9.05,48.52]},"properties":{"name":"from the server","osm_type":"N","osm_id":1}}]}"""
        const val PHONE = """{"type":"FeatureCollection","features":[]}"""
    }
}
