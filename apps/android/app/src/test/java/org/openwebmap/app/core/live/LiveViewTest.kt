package org.openwebmap.app.core.live

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.text.Incoming
import org.openwebmap.app.core.text.liveIn
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok

/** Live links (web: `liveLinkFrom` in LiveShare.tsx) and what the viewer makes of the relay's answer. */
class LiveViewTest {
    private val id = "AbCdEfGhIjKlMnOp"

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
        http.on("/api/places/v1/live/$id") { ok(Json.encodeToString(LiveBlob.serializer(), encryptPosition(key, position))) }
        assertEquals(LiveViewResult.Position(position), fetchLive(http, LiveLink(id, text)))
        // another key: the link is broken
        assertEquals(LiveViewResult.Invalid, fetchLive(http, LiveLink(id, newLiveKey().second)))
        assertEquals(LiveViewResult.Invalid, fetchLive(http, LiveLink(id, "")))
    }

    @Test
    fun `tells waiting, ended and failed apart`() = runTest {
        val text = newLiveKey().second
        val http = FakeHttp()
        val link = LiveLink(id, text)
        http.on("/api/places/v1/live/$id") { ok("""{"expiresAt":"2026-12-04T11:00:00Z"}""") }
        assertEquals(LiveViewResult.Waiting, fetchLive(http, link))
        http.on("/api/places/v1/live/$id") { HttpResponse(404, "") }
        assertEquals(LiveViewResult.Ended, fetchLive(http, link))
        http.on("/api/places/v1/live/$id") { HttpResponse(502, "") }
        assertEquals(LiveViewResult.Failed, fetchLive(http, link))
    }
}
