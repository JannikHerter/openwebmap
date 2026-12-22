package org.openwebmap.app.data

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.openwebmap.app.core.api.BackgroundSearch
import org.openwebmap.app.core.api.SlowSearch
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class ForegroundRequestsTest {
    @Test
    fun `a worker cannot send follow-up coordinates to another gateway even on the same host`() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val requests = AtomicInteger()
        server.createContext("/") { exchange ->
            requests.incrementAndGet()
            exchange.use { it.sendResponseHeaders(200, -1) }
        }
        server.start()
        try {
            val first = "http://127.0.0.1:${server.address.port}/first"
            val second = "http://127.0.0.1:${server.address.port}/second"
            var active = first
            val api = OkHttpApi { active }
            runBlocking {
                withContext(RequestServer(first)) {
                    assertTrue(api.get("/api/places/v1/warnings").ok)
                    suspend fun rejected(request: suspend () -> Unit) {
                        try {
                            async(Dispatchers.IO) { request() }.await()
                            fail("A request for the previous gateway was sent")
                        } catch (_: CancellationException) {
                        }
                    }
                    rejected { api.getFromServer("/api/search/api", emptyList(), second) }
                    active = second
                    rejected { api.get("/api/places/v1/warnings") }
                    rejected { api.postJson("/api/route/route", "{}") }
                    rejected { api.postJsonToServer("/api/route/route", "{}", first) }
                    rejected { api.getBytes("/api/places/v1/image/photo") }
                    rejected { api.getRange("/tiles/basemap.pmtiles", 0, 256) }
                }
                // Independent work on the new server is unaffected.
                assertTrue(api.get("/api/search/api").ok)
                assertEquals(2, requests.get())
            }
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `long searches waiting at the gateway are marked and don't hold up the route to drive`() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val pool = Executors.newCachedThreadPool()
        val waiting = CountDownLatch(5)
        val release = CountDownLatch(1)
        server.executor = pool
        server.createContext("/api/route/route") { exchange ->
            exchange.use {
                if (it.requestHeaders.getFirst("X-Owm-Lane") == "background") {
                    waiting.countDown()
                    release.await()
                }
                it.sendResponseHeaders(200, -1)
            }
        }
        server.start()
        try {
            val api = OkHttpApi { "http://127.0.0.1:${server.address.port}" }
            runBlocking {
                val searches = List(5) {
                    async(BackgroundSearch.LONG, CoroutineStart.UNDISPATCHED) { api.postJsonToServer("/api/route/route", "{}") }
                }
                try {
                    assertTrue(waiting.await(60, TimeUnit.SECONDS))
                    assertTrue(api.postJson("/api/route/route", "{}").ok)
                } finally {
                    release.countDown()
                }
                assertTrue(searches.awaitAll().all { it.ok })
            }
        } finally {
            server.stop(0)
            pool.shutdownNow()
        }
    }

    @Test
    fun `a far ride or walk may take the router 45 seconds, every other route 15 with 10 for the first byte`() {
        val api = OkHttpApi { "http://127.0.0.1:1" }
        runBlocking {
            val route = api.clientFor("/api/route/route")
            val slow = withContext(SlowSearch) { api.clientFor("/api/route/route") }
            // both: the router sends nothing until it has the answer, so the read waits as long as the call
            assertEquals(45_000, slow.callTimeoutMillis)
            assertEquals(45_000, slow.readTimeoutMillis)
            // slots of its own: a far ride's alternatives must not hold up a search for that long
            assertFalse(slow.dispatcher === route.dispatcher)
            val others = withContext(SlowSearch) { listOf("/api/route/optimized_route", "/api/route/trace_attributes").map { api.clientFor(it) } }
            // and those nobody waits for: they may queue at the gateway, however far, but never before the opened ride
            val hidden = withContext(BackgroundSearch.LONG) { api.clientFor("/api/route/route") }
            assertEquals(45_000, hidden.callTimeoutMillis)
            assertEquals(45_000, hidden.readTimeoutMillis)
            assertFalse(hidden.dispatcher === slow.dispatcher)
            for (usual in others + route) {
                assertEquals(15_000, usual.callTimeoutMillis)
                assertEquals(10_000, usual.readTimeoutMillis)
            }
        }
    }

    @Test
    fun `search directions and a selected card finish while five thumbnails are pending`() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val pool = Executors.newCachedThreadPool()
        val pending = CountDownLatch(5)
        val release = CountDownLatch(1)
        server.executor = pool
        server.createContext("/maps/api/") { exchange ->
            exchange.use {
                if (it.requestURI.query == "brief=1") {
                    pending.countDown()
                    release.await()
                }
                it.sendResponseHeaders(200, -1)
            }
        }
        server.start()
        try {
            val api = OkHttpApi { "http://127.0.0.1:${server.address.port}/maps" }
            runBlocking {
                assertTrue(api.canOverlapAlternatives(5))
                val cards = List(5) {
                    async(start = CoroutineStart.UNDISPATCHED) { api.get("/api/places/v1/media", listOf("brief" to "1")) }
                }
                try {
                    assertTrue(pending.await(5, TimeUnit.SECONDS))
                    assertFalse(api.canOverlapAlternatives(3))
                    withTimeout(5_000) {
                        assertTrue(api.get("/api/search/api").ok)
                        assertTrue(api.get("/api/search/reverse").ok)
                        assertTrue(api.get("/api/places/v1/media", listOf("lat" to "50.94", "lon" to "6.95")).ok)
                        assertTrue(api.postJson("/api/route/route", "{}").ok)
                        assertTrue(api.get("/api/transit/v6/plan").ok)
                    }
                } finally {
                    release.countDown()
                }
                assertTrue(cards.awaitAll().all { it.ok })
            }
        } finally {
            server.stop(0)
            pool.shutdownNow()
        }
    }
}
