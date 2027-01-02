package org.openwebmap.app.core.timeline

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat

class TimelineWritesTest {
    private val writes = TimelineWrites { 5_000L }
    private val at = LngLat(9.05, 48.52)
    private fun point(t: Long) = TimelinePoint(t, at)

    @Test
    fun `a delayed batch respects both deleted days and keeps the points between and after them`() {
        val batch = listOf(999L, 1_000L, 1_999L, 2_000L, 4_000L, 5_000L, 5_001L).map(::point)
        val before = writes.deletionCount
        writes.delete(1_000L until 2_000L) {}
        writes.delete(4_000L until 6_000L) {}
        val stored = mutableListOf<TimelinePoint>()
        writes.add(batch) { stored.addAll(it) }
        assertEquals(listOf(point(999), point(2_000), point(5_001)), stored)
        assertFalse(writes.addName(LookedUpName(1_999, at, "Deleted"), before) { error("late lookup") })
        assertTrue(writes.addName(LookedUpName(2_000, at, "Kept"), before) {})
    }

    @Test
    fun `a new overnight visit clipped to the same midnight can be named`() {
        val name = LookedUpName(4_000, at, "Library")
        val before = writes.deletionCount
        writes.delete(4_000L until 6_000L) {}
        val stored = mutableListOf<LookedUpName>()
        assertFalse(writes.addName(name, before) { stored.add(it) })
        assertTrue(writes.addName(name, writes.deletionCount) { stored.add(it) })
        assertEquals(listOf(name), stored)
    }

    @Test
    fun `deletion cannot slip between a check and its database write`() {
        // Check the lock inside each database operation, without depending on thread scheduling.
        writes.add(listOf(point(1_000))) { assertTrue(Thread.holdsLock(writes)) }
        writes.addName(LookedUpName(1_000, at, "Library"), writes.deletionCount) { assertTrue(Thread.holdsLock(writes)) }
        writes.delete(0L until 2_000L) { assertTrue(Thread.holdsLock(writes)) }
    }
}
