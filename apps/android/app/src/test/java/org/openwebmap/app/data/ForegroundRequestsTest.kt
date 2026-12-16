package org.openwebmap.app.data

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class ForegroundRequestsTest {
    @Test
    fun `search and directions finish while all five place requests are still pending`() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val pool = Executors.newCachedThreadPool()
        val pending = CountDownLatch(5)
        val release = CountDownLatch(1)
        server.executor = pool
        server.createContext("/maps/api/") { exchange ->
            exchange.use {
                if (it.requestURI.path.startsWith("/maps/api/places/")) {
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
                val cards = List(5) { async(start = CoroutineStart.UNDISPATCHED) { api.get("/api/places/v1/media") } }
                try {
                    assertTrue(pending.await(5, TimeUnit.SECONDS))
                    withTimeout(5_000) {
                        assertTrue(api.get("/api/search/api").ok)
                        assertTrue(api.get("/api/search/reverse").ok)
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
