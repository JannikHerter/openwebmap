package org.openwebmap.app.core.trip

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok

class JunctionNetworksTest {
    private val a = "https://a.example/maps"
    private val b = "https://b.example/maps"
    private val cycling = "/tiles/junctions-cycling.json"
    private val hiking = "/tiles/junctions-hiking.json"
    private var server = a
    private val http = FakeHttp()
    private val networks = JunctionNetworks(http) { server }

    private suspend fun plan() = resolveJunctions(networks.of("cycling"), listOf("12", "45"), LngLat(5.1, 52.09))

    @Test
    fun `the same numbers use the current server's junctions, including its path prefix`() = runTest {
        http.on(cycling) {
            when (it.server ?: server) {
                a -> ok("""[[5.1,52.09,"12"],[5.12,52.1,"45"]]""")
                b -> ok("""[[5.2,52.09,"12"],[5.22,52.1,"45"]]""")
                "$b/west" -> ok("[]")
                else -> error("unexpected server")
            }
        }
        http.on(hiking) { ok("""[[5.3,52.09,"12"]]""") }

        assertEquals(JunctionsResolved.Found(listOf(LngLat(5.1, 52.09), LngLat(5.12, 52.1))), plan())
        server = b
        repeat(2) {
            assertEquals(JunctionsResolved.Found(listOf(LngLat(5.2, 52.09), LngLat(5.22, 52.1))), plan())
            assertEquals(LngLat(5.3, 52.09), networks.of("hiking").single().at)
        }
        server = "$b/west"
        assertEquals(JunctionsResolved.Missing("12"), plan())
        assertTrue(http.requests.all { it.method == "GET" })
        assertEquals(listOf(a, b, server), http.to(cycling).map { it.server })
        assertEquals(listOf(b), http.to(hiking).map { it.server })
    }

    @Test
    fun `a late answer from the previous server cannot be routed or reused`() = runTest {
        val reply = CompletableDeferred<Unit>()
        http.on(cycling) {
            if ((it.server ?: server) == a) {
                reply.await()
                ok("""[[5.1,52.09,"12"],[5.12,52.1,"45"]]""")
            } else ok("[]")
        }
        val old = async(start = CoroutineStart.UNDISPATCHED) { runCatching { plan() } }
        server = b
        reply.complete(Unit)
        assertTrue(old.await().exceptionOrNull() is ApiException)
        assertEquals(JunctionsResolved.Missing("12"), plan())
        assertEquals(listOf(a, b), http.to(cycling).map { it.server })
    }
}
