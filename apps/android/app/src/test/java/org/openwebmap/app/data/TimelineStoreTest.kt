package org.openwebmap.app.data

import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.timeline.LookedUpName
import org.openwebmap.app.core.timeline.TimelinePoint
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class TimelineStoreTest {
    private val store = TimelineStore(ApplicationProvider.getApplicationContext(), name = null, now = { 10_000L })

    @After
    fun close() = store.close()

    private fun p(t: Long, lon: Double = 9.05, acc: Double? = 10.0, speed: Double? = null) = TimelinePoint(t, LngLat(lon, 48.52), acc, speed)

    @Test
    fun `positions come back in time order, within the asked span`() {
        store.add(listOf(p(3_000), p(1_000, acc = null, speed = 1.5), p(2_000)))
        assertEquals(listOf(1_000L, 2_000L, 3_000L), store.between(0, 10_000).map { it.timeMs })
        assertEquals(listOf(p(1_000, acc = null, speed = 1.5)), store.between(1_000, 2_000))
        assertEquals(1_000L to 3_000L, store.span())
    }

    @Test
    fun `a position of the same time replaces the stored one`() {
        store.add(listOf(p(1_000, lon = 9.0)))
        store.add(listOf(p(1_000, lon = 9.1)))
        assertEquals(9.1, store.between(0, 2_000).single().at.lon, 0.0)
    }

    @Test
    fun `a day or everything deleted`() {
        store.add((0 until 10).map { p(it * 1_000L) })
        assertEquals(3, store.deleteBetween(2_000, 5_000))
        assertEquals(listOf(0L, 1_000L, 5_000L, 6_000L, 7_000L, 8_000L, 9_000L), store.between(0, 100_000).map { it.timeMs })
        store.deleteAll()
        assertNull(store.span())
    }

    @Test
    fun `a name asked for goes with the day of its visit`() {
        val library = LookedUpName(3_000, LngLat(9.05, 48.52), "Stadtbibliothek")
        val cafe = LookedUpName(90_000, LngLat(9.06, 48.52), "Café")
        store.addName(library, store.deletionCount)
        store.addName(cafe, store.deletionCount)
        assertEquals(setOf(library, cafe), store.names().toSet())
        store.deleteBetween(2_000, 5_000)
        assertEquals(listOf(cafe), store.names())
        store.deleteAll()
        assertEquals(emptyList<LookedUpName>(), store.names())
    }

    @Test
    fun `a queued batch and a pending lookup cannot restore a deleted day or cleared history`() = runBlocking {
        suspend fun delayedWrites(time: Long, delete: () -> Unit) {
            val point = p(time)
            store.add(listOf(point))
            val before = store.deletionCount
            val release = CompletableDeferred<Unit>()
            val batch = async(start = CoroutineStart.UNDISPATCHED) {
                release.await()
                store.add(listOf(point))
            }
            val lookup = async(start = CoroutineStart.UNDISPATCHED) {
                release.await()
                store.addName(LookedUpName(time, point.at, "Library"), before)
            }
            delete()
            release.complete(Unit)
            batch.await()
            assertFalse(lookup.await())
            assertNull(store.span())
            assertEquals(emptyList<LookedUpName>(), store.names())
        }
        delayedWrites(3_000) { store.deleteBetween(2_000, 5_000) }
        delayedWrites(7_000) { store.deleteAll() }
        store.add(listOf(p(10_001)))
        assertEquals(listOf(p(10_001)), store.between(0, 20_000))
    }
}
