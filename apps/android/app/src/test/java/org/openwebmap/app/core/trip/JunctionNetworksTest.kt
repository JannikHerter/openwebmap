package org.openwebmap.app.core.trip

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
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
    private val tile = "/tiles/junctions/cycling-10-104.json"
    private var server = a
    private val http = FakeHttp()
    private val networks = JunctionNetworks(http) { server }

    private suspend fun plan() = networks.resolve("cycling", listOf("12", "45"), LngLat(5.1, 52.09))

    private fun local(rows: String, id: String = "cycling-10-104") =
        ok("""{"tile":"$id","radiusM":65000,"junctions":$rows}""")

    @Test
    fun `one cell serves edits and ties in file order, another cell and network load anew`() = runTest {
        http.on(tile) { local("""[[5.34375,52.25,"007"],[5.15625,52.25,"7"],[5.34375,52.25,"7"]]""") }
        val next = "/tiles/junctions/cycling-11-104.json"
        val walk = "/tiles/junctions/hiking-10-104.json"
        http.on(next) { local("[]", "cycling-11-104") }
        http.on(walk) { local("[]", "hiking-10-104") }
        val near = LngLat(5.25, 52.25)
        val seven = listOf("7")
        assertEquals(JunctionsResolved.Found(listOf(LngLat(5.34375, 52.25))), networks.resolve("cycling", seven, near))
        assertEquals(JunctionsResolved.Found(listOf(LngLat(5.15625, 52.25))), networks.resolve("cycling", seven, LngLat(5.13789, 52.2444)))
        assertEquals(JunctionsResolved.Missing("99", "7"), networks.resolve("cycling", seven + "99", near))
        // Cross the cell edge, then skip the current junction and its duplicate 39 times.
        val points = List(40) { LngLat(if (it % 2 == 0) 5.34375 else 5.15625, 52.25) }
        assertEquals(JunctionsResolved.Found(points), networks.resolve("cycling", List(40) { "7" }, LngLat(5.5, 52.25)))
        assertEquals(JunctionsResolved.Missing("7"), networks.resolve("cycling", seven, LngLat(5.9, 52.25)))
        assertEquals(JunctionsResolved.Missing("7"), networks.resolve("hiking", seven, near))
        assertEquals(listOf(tile, next, walk), http.requests.map { it.path })
        assertTrue(http.requests.all { it.server == a && it.method == "GET" && it.body == null && it.query.isEmpty() })
    }

    @Test
    fun `the whole first search circle is required before reporting a miss`() = runTest {
        http.on(tile) { ok("""{"tile":"cycling-10-104","radiusM":29000,"junctions":[]}""") }
        http.on(cycling) { ok("""[[5.25,52.518,"7"]]""") }
        val actual = networks.resolve("cycling", listOf("7"), LngLat(5.25, 52.25))
        assertEquals(JunctionsResolved.Found(listOf(LngLat(5.25, 52.518))), actual)
        assertEquals(listOf(tile, cycling), http.requests.map { it.path })
    }

    @Test
    fun `an uncovered search starts over on one complete build, with or without a local candidate`() = runTest {
        val start = LngLat(5.25, 52.49)
        val earlier = """[5.25,52.71,"1"],[5.25,52.82,"2"]"""
        val expected = JunctionsResolved.Found(listOf(LngLat(5.25, 52.70), LngLat(5.25, 52.82), LngLat(5.25, 52.84)))
        http.on(cycling) { ok("""[[5.25,52.70,"1"],[5.25,52.82,"2"],[5.25,52.84,"3"]]""") }
        for (extra in listOf("", """,[5.25,52.72,"3"]""")) {
            http.on(tile) { local("[$earlier$extra]") }
            val fresh = JunctionNetworks(http) { server }
            assertEquals(expected, fresh.resolve("cycling", listOf("1", "2", "3"), start))
            assertEquals(JunctionsResolved.Missing("4", "2"), fresh.resolve("cycling", listOf("1", "2", "4"), start))
        }
        assertEquals(listOf(tile, cycling, tile, cycling), http.requests.map { it.path })
    }

    @Test
    fun `a malformed row invalidates the cell and a failed full request can be retried`() = runTest {
        http.on(tile) { local("""[[5.1,52.09,"12"],[]]""") }
        assertTrue(runCatching { plan() }.exceptionOrNull() is ApiException)
        http.on(cycling) { ok("[]") }
        assertEquals(JunctionsResolved.Missing("12"), plan())
        assertEquals(listOf(tile, cycling, tile, cycling), http.requests.map { it.path })
    }

    @Test
    fun `cancellation or a server switch while waiting cannot start a fallback or seed the cache`() = runTest {
        val reply = CompletableDeferred<Unit>()
        http.on(tile) {
            if (it.server == a) {
                reply.await()
                null // The old server has only the full file.
            } else local("[]")
        }
        val cancelled = async(start = CoroutineStart.UNDISPATCHED) { plan() }
        cancelled.cancelAndJoin()
        val old = async(start = CoroutineStart.UNDISPATCHED) { runCatching { plan() } }
        server = b
        reply.complete(Unit)
        assertTrue(old.await().exceptionOrNull() is ApiException)
        assertEquals(JunctionsResolved.Missing("12"), plan())
        assertEquals(listOf(a, a, b), http.requests.map { it.server })
        assertTrue(http.requests.all { it.path == tile })
    }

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
            assertEquals(JunctionsResolved.Found(listOf(LngLat(5.3, 52.09))), networks.resolve("hiking", listOf("12"), LngLat(5.1, 52.09)))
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
