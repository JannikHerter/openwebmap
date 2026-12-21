package org.openwebmap.app.core.live

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.text.Incoming
import org.openwebmap.app.core.text.liveIn
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok

/** Live links (web: `liveLinkFrom` in LiveShare.tsx) and what the viewer makes of the relay's answer. */
@OptIn(ExperimentalCoroutinesApi::class)
class LiveViewTest {
    private val id = "AbCdEfGhIjKlMnOp"
    private val path = "/api/places/v1/live/$id"

    @Test
    fun `reads links of our server only`() {
        val server = "https://maps.example.org"
        assertEquals(LiveLink(id, "key"), parseLiveLink("https://maps.example.org/?live=$id#k=key", server))
        assertEquals(LiveLink(id, ""), parseLiveLink("https://maps.example.org/?live=$id", server))
        assertEquals(LiveLink(id, "key"), parseLiveLink("https://MAPS.example.org?x=1&live=$id#k=key", server))
        assertNull(parseLiveLink("https://other.example.org/?live=$id#k=key", server))
        assertNull(parseLiveLink("http://maps.example.org/?live=$id#k=key", server))
        assertNull(parseLiveLink("https://maps.example.org:8443/?live=$id#k=key", server))
        assertNull(parseLiveLink("https://maps.example.org/elsewhere/?live=$id#k=key", server))
        assertNull(parseLiveLink("https://maps.example.org/?live=short#k=key", server))
        assertNull(parseLiveLink("https://maps.example.org/?live=$id#k=key", ""))
    }

    @Test
    fun `reads links of a server under a path`() {
        val server = "http://10.0.2.2:8080/owm"
        assertEquals(LiveLink(id, "k"), parseLiveLink("http://10.0.2.2:8080/owm/?live=$id#k=k", server))
        assertEquals(LiveLink(id, "k"), parseLiveLink("http://10.0.2.2:8080/owm?live=$id#k=k", server))
        assertNull(parseLiveLink("http://10.0.2.2:8080/?live=$id#k=k", server))
    }

    @Test
    fun `finds a live link in a shared text`() {
        val server = "https://maps.example.org"
        assertEquals(
            Incoming.Live(LiveLink(id, "abc")),
            liveIn("Follow me: https://maps.example.org/?live=$id#k=abc until 5", server),
        )
        // another server's link is recognised, but not followed
        assertEquals(Incoming.Live(null), liveIn("https://other.example/?live=$id#k=abc", server))
        assertNull(liveIn("https://maps.example.org/?place=node/1", server))
    }

    @Test
    fun `decrypts the latest position`() = runTest {
        val (key, text) = newLiveKey()
        val position = LivePosition(52.37, 4.89, 8.0, 1_795_000_000_000)
        val http = FakeHttp()
        http.on(path) { ok(Json.encodeToString(LiveBlob.serializer(), encryptPosition(key, position))) }
        assertEquals(LiveViewResult.Position(position), liveUpdates(http, LiveLink(id, text)).first())
        // another key: the link is broken
        assertEquals(listOf(LiveViewResult.Invalid), liveUpdates(http, LiveLink(id, newLiveKey().second)).toList())
        assertEquals(listOf(LiveViewResult.Invalid), liveUpdates(http, LiveLink(id, "")).toList())
        assertEquals(2, http.requests.size)
    }

    @Test
    fun `waits from the empty share and renews on a quiet timeout without replaying a fix`() = runTest {
        val (key, text) = newLiveKey()
        val position = LivePosition(52.37, 4.89, 8.0, 1_795_000_000_000)
        val blob = encryptPosition(key, position)
        val http = FakeHttp()
        http.on(path) {
            when (http.requests.size) {
                1 -> ok("""{"version":"waiting01234"}""")
                2 -> ok("""{"iv":"${blob.iv}","data":"${blob.data}","version":"updated01234"}""")
                3 -> {
                    delay(12_000)
                    HttpResponse(204, "")
                }
                else -> HttpResponse(404, "")
            }
        }
        val results = liveUpdates(http, LiveLink(id, text)) { testScheduler.currentTime }.toList()
        assertEquals(listOf(LiveViewResult.Waiting, LiveViewResult.Position(position), LiveViewResult.Ended), results)
        assertEquals(12_000L, testScheduler.currentTime)
        assertEquals(listOf(null, "waiting01234", "updated01234", "updated01234"), http.requests.map { it.param("after") })
        assertTrue(http.requests.all { it.path == path && it.query.size <= 1 && it.body == null && it.bearer == null })
    }

    @Test
    fun `backs off on old or busy relays, a proxy ignoring after and failed reads`() = runTest {
        val http = FakeHttp()
        val times = mutableListOf<Long>()
        http.on(path) {
            times += testScheduler.currentTime
            when (times.size) {
                1 -> ok("""{"expiresAt":"2026-12-04T11:00:00Z"}""")
                2, 3 -> ok("""{"version":"waiting01234"}""")
                4 -> throw ApiException("connection lost")
                5 -> HttpResponse(502, "")
                6 -> ok("""{"version":"not a version"}""")
                else -> HttpResponse(404, "")
            }
        }
        val results = liveUpdates(http, LiveLink(id, newLiveKey().second)) { testScheduler.currentTime }.toList()
        assertEquals(2, results.count { it == LiveViewResult.Failed })
        assertEquals(LiveViewResult.Ended, results.last())
        assertEquals(listOf(0L, 10_000L, 10_000L, 20_000L, 30_000L, 40_000L, 50_000L), times)
        assertTrue(http.requests.drop(4).all { it.query.isEmpty() })
    }

    @Test
    fun `cancelling the viewer cancels the outstanding read`() = runTest {
        val http = FakeHttp()
        var cancelled = false
        http.on(path) {
            if (it.query.isEmpty()) return@on ok("""{"version":"waiting01234"}""")
            try {
                awaitCancellation()
            } finally {
                cancelled = true
            }
        }
        val job = launch { liveUpdates(http, LiveLink(id, newLiveKey().second)).collect {} }
        runCurrent()
        assertEquals(2, http.requests.size)
        job.cancelAndJoin()
        assertTrue(cancelled)
    }
}
