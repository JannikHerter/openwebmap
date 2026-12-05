package org.openwebmap.app.core.live

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok
import java.time.Instant

/**
 * The share's rules from the web app's live/session.ts (which has no test of its own): what is
 * sent when, and that a stop reaches the relay.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class LiveSharingTest {
    private val start = Instant.parse("2026-12-04T10:00:00Z").toEpochMilli()
    private val id = "AbCdEfGhIjKlMnOp"
    private val path = "/api/places/v1/live/$id"

    private class MemoryStore : LiveStore {
        var share: StoredShare? = null
        var pending: List<Revocation> = emptyList()
        override fun load() = share
        override fun save(share: StoredShare?) {
            this.share = share
        }
        override fun revocations() = pending
        override fun saveRevocations(list: List<Revocation>) {
            pending = list
        }
    }

    private class Setup(val sharing: LiveSharing, val http: FakeHttp, val store: MemoryStore, val fixes: MutableSharedFlow<Fix>) {
        /** The server set in the app's settings. */
        var server = "https://owm.test"
    }

    private fun TestScope.setup(firstFix: Fix? = Fix(LngLat(6.9583, 50.9413), accuracyM = 12.4), minutes: Int = 60): Setup {
        val http = FakeHttp()
        val expires = Instant.ofEpochMilli(start + minutes * 60_000L).toString()
        http.on("/api/places/v1/live") { HttpResponse(201, """{"id":"$id","token":"secret","expiresAt":"$expires"}""") }
        http.on(path) { HttpResponse(204, "") }
        val store = MemoryStore()
        val fixes = MutableSharedFlow<Fix>(extraBufferCapacity = 8)
        lateinit var setup: Setup
        val sharing = LiveSharing(
            scope = backgroundScope,
            http = http,
            store = store,
            fixes = fixes,
            firstFix = { firstFix },
            locationOk = { true },
            serverUrl = { setup.server },
            nowMs = { start + testScheduler.currentTime },
        )
        setup = Setup(sharing, http, store, fixes)
        return setup
    }

    private fun Setup.puts() = http.requests.filter { it.method == "PUT" }

    private fun Setup.sent(index: Int): LivePosition {
        val key = importLiveKey(sharing.state.value!!.url.substringAfter("#k="))!!
        return decryptPosition(key, Json.decodeFromString(LiveBlob.serializer(), puts()[index].body!!))!!
    }

    @Test
    fun `does not start without a position`() = runTest {
        val s = setup(firstFix = null)
        try {
            s.sharing.start(60)
            fail("started")
        } catch (_: NoLocationException) {
        }
        assertTrue(s.http.requests.isEmpty())
        assertNull(s.sharing.state.value)
    }

    @Test
    fun `starts a share and sends the encrypted position with its token`() = runTest {
        val s = setup()
        s.sharing.start(60)
        val post = s.http.requests.single()
        assertEquals("POST", post.method)
        assertEquals("""{"minutes":60}""", post.body)
        val state = s.sharing.state.value!!
        assertEquals(LiveStatus.STARTING, state.status)
        assertTrue(state.url, state.url.startsWith("https://owm.test/?live=$id#k="))
        assertEquals(start + 3_600_000, state.expiresAt)
        // kept for a restart
        assertEquals(id, s.store.share?.id)

        runCurrent()
        s.fixes.emit(Fix(LngLat(6.9583, 50.9413), accuracyM = 12.4))
        runCurrent()
        assertEquals("secret", s.puts().single().bearer)
        assertEquals(LivePosition(50.9413, 6.9583, 12.0, start), s.sent(0))
        assertEquals(LiveStatus.LIVE, s.sharing.state.value?.status)
        assertEquals(start, s.sharing.state.value?.lastSentAt)
    }

    @Test
    fun `sends at most every 10 s or 25 m`() = runTest {
        val s = setup()
        s.sharing.start(60)
        runCurrent()
        s.fixes.emit(Fix(LngLat(6.9583, 50.9413)))
        runCurrent()
        advanceTimeBy(3_000)
        s.fixes.emit(Fix(LngLat(6.9584, 50.9413))) // 7 m, 3 s later: not yet
        runCurrent()
        assertEquals(1, s.puts().size)
        s.fixes.emit(Fix(LngLat(6.9590, 50.9413))) // 49 m: right away
        runCurrent()
        assertEquals(2, s.puts().size)
        advanceTimeBy(10_500)
        s.fixes.emit(Fix(LngLat(6.9591, 50.9413))) // 7 m but 10 s later
        runCurrent()
        assertEquals(3, s.puts().size)
    }

    @Test
    fun `says it is still there every minute when it does not move`() = runTest {
        val s = setup()
        s.sharing.start(60)
        runCurrent()
        s.fixes.emit(Fix(LngLat(6.9583, 50.9413)))
        runCurrent()
        advanceTimeBy(60_500)
        assertEquals(2, s.puts().size)
        // confirmed now, not when the fix was taken
        assertEquals(start + 60_000, s.sent(1).t)
    }

    @Test
    fun `ends when the relay no longer knows the share`() = runTest {
        val s = setup()
        s.http.on(path) { HttpResponse(404, "") }
        s.sharing.start(60)
        runCurrent()
        s.fixes.emit(Fix(LngLat(6.9583, 50.9413)))
        runCurrent()
        assertEquals(LiveStatus.ENDED, s.sharing.state.value?.status)
        assertNull(s.store.share)
        s.sharing.dismissEnded()
        assertNull(s.sharing.state.value)
    }

    @Test
    fun `ends on its own when the time is up`() = runTest {
        val s = setup(minutes = 15)
        s.sharing.start(15)
        advanceTimeBy(15 * 60_000L + 1)
        assertEquals(LiveStatus.ENDED, s.sharing.state.value?.status)
        assertNull(s.store.share)
        // nothing left to stop: the note goes, nothing is asked of the relay
        s.sharing.stop()
        runCurrent()
        assertNull(s.sharing.state.value)
        assertTrue(s.http.requests.none { it.method == "DELETE" })
    }

    @Test
    fun `sharing again keeps the ended note until the new share runs`() = runTest {
        val s = setup(minutes = 15)
        s.sharing.start(15)
        advanceTimeBy(15 * 60_000L + 1)
        assertEquals(LiveStatus.ENDED, s.sharing.state.value?.status)
        // the relay can't be reached: the note stays (the banner shows the failure there)
        s.http.on("/api/places/v1/live") { HttpResponse(503, "") }
        try {
            s.sharing.start(240)
            fail("started")
        } catch (_: ApiException) {
        }
        assertEquals(LiveStatus.ENDED, s.sharing.state.value?.status)
        // (a share that didn't run doesn't count as the last one)
        assertEquals(15, s.sharing.lastMinutes)
        // and then it can: a new share with a new link
        s.http.on("/api/places/v1/live") {
            HttpResponse(201, """{"id":"NewShareIdAbCdEf","token":"t2","expiresAt":"${Instant.ofEpochMilli(start + 60 * 60_000L)}"}""")
        }
        s.sharing.start(15)
        val state = s.sharing.state.value!!
        assertEquals(LiveStatus.STARTING, state.status)
        assertEquals("NewShareIdAbCdEf", state.id)
    }

    @Test
    fun `a stop is retried until the relay confirms it`() = runTest {
        val s = setup()
        var answers = 0
        s.http.on(path) { r -> if (r.method == "DELETE") HttpResponse(if (++answers < 3) 503 else 204, "") else null }
        s.sharing.start(60)
        runCurrent()
        s.sharing.stop()
        assertEquals(LiveStatus.STOPPING, s.sharing.state.value?.status)
        runCurrent()
        assertEquals(1, s.store.pending.size)
        assertNull(s.store.share)
        advanceTimeBy(2_001)
        advanceTimeBy(5_001)
        val deletes = s.http.requests.filter { it.method == "DELETE" }
        assertEquals(3, deletes.size)
        assertTrue(deletes.all { it.bearer == "secret" && it.path == path })
        assertTrue(s.store.pending.isEmpty())
        assertNull(s.sharing.state.value)
    }

    @Test
    fun `goes on after a restart, and finishes stops that were not confirmed`() = runTest {
        val s = setup()
        val (_, keyText) = newLiveKey()
        s.store.share = StoredShare(id, "secret", keyText, start + 600_000, "https://owm.test")
        s.store.pending = listOf(Revocation("ZZZZZZZZZZZZZZZZ", "old", start + 600_000, "https://old.test"))
        s.sharing.resume()
        runCurrent()
        assertEquals("DELETE", s.http.requests.single().method)
        assertEquals("/api/places/v1/live/ZZZZZZZZZZZZZZZZ", s.http.requests.single().path)
        // on the relay it was started on
        assertEquals("https://old.test", s.http.requests.single().server)
        assertTrue(s.store.pending.isEmpty())
        val state = s.sharing.state.value
        assertNotNull(state)
        assertEquals("https://owm.test/?live=$id#k=$keyText", state!!.url)
        s.fixes.emit(Fix(LngLat(6.9583, 50.9413)))
        runCurrent()
        assertEquals(1, s.puts().size)
    }

    @Test
    fun `forgets a share that ran out while the app was closed`() = runTest {
        val s = setup()
        s.store.share = StoredShare(id, "secret", newLiveKey().second, start - 1, "https://owm.test")
        s.sharing.resume()
        assertNull(s.store.share)
        assertNull(s.sharing.state.value)
    }

    @Test
    fun `stays on the relay it was started on when another server is set`() = runTest {
        val s = setup()
        s.sharing.start(60)
        runCurrent()
        s.server = "https://other.test"
        s.fixes.emit(Fix(LngLat(6.9583, 50.9413)))
        runCurrent()
        assertTrue(s.sharing.state.value!!.url.startsWith("https://owm.test/?live="))
        s.sharing.stop()
        runCurrent()
        val writes = s.http.requests.filter { it.bearer == "secret" }
        assertEquals(listOf("PUT", "DELETE"), writes.map { it.method })
        // the token never goes to the other server, and the link is the relay's
        assertTrue(s.http.requests.all { it.server == "https://owm.test" })
    }
}
