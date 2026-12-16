package org.openwebmap.app.core.geo

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TileCacheTest {
    @Test
    fun `different keys load in parallel and successful misses count in the LRU`() = runTest {
        val cache = TileCache<Int, String?>(2)
        val other = CompletableDeferred<String>()
        val first = async(start = CoroutineStart.UNDISPATCHED) { cache.get(1) { other.await() } }
        assertNull(cache.get(2) { null })
        other.complete("one")
        assertEquals("one", first.await())
        assertNull(cache.get(2) { error("negative cache lost") })
        assertEquals("three", cache.get(3) { "three" })
        assertEquals("reloaded", cache.get(1) { "reloaded" })
    }

    @Test
    fun `if a pan cancels the requester a live waiter can still get its tile`() = runTest {
        val cache = TileCache<Int, String>(2)
        val first = async(start = CoroutineStart.UNDISPATCHED) { cache.get(1) { awaitCancellation() } }
        val next = async(start = CoroutineStart.UNDISPATCHED) { cache.get(1) { "retry" } }
        assertTrue(next.isActive)
        first.cancelAndJoin()
        assertEquals("retry", next.await())
        assertEquals("retry", cache.get(1) { error("retry lost") })
    }
}
